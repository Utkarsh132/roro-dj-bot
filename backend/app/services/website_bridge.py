"""Local website SSO, with live revocation and no credential/account guessing.

Only server HMAC assertions bound to method, URL and body enter this transport.
Every private repository check revalidates the website DB session through its
local signed endpoint. Existing DJ users/passwords/owners are never relabelled.
"""
import base64
from datetime import datetime
import hashlib
import hmac
import ipaddress
import json
import logging
import re
import secrets
import threading
import time
from uuid import uuid4

import httpx

from app.db.models import AuthSessionModel, UserModel, WebsiteIdentityModel, utc_now
from app.services.auth import AuthContext, aware
from app.services.exceptions import AuthenticationError, AuthenticationVerificationUnavailableError, CopilotAccessError
from app.services.request_timing import current_timing, timing_correlation

logger = logging.getLogger(__name__)

_nonces: dict[str, float] = {}
_nonce_lock = threading.Lock()


def encode_assertion(claims: dict, key: str) -> tuple[str, str]:
    encoded = base64.urlsafe_b64encode(json.dumps(claims, separators=(",", ":")).encode()).decode().rstrip("=")
    return encoded, hmac.new(key.encode(), encoded.encode(), hashlib.sha256).hexdigest()


class WebsiteBridge:
    def __init__(self, factory, settings, *, client_scope=None):
        self.factory, self.settings = factory, settings
        self._client_scope = client_scope

    def _key(self):
        key = self.settings.website_bridge_secret
        if not key:
            raise AuthenticationVerificationUnavailableError("Website access could not be verified")
        return key.get_secret_value()

    def authenticate(self, request) -> AuthContext:
        if not self.settings.copilot_enabled:
            raise CopilotAccessError("copilot_disabled")
        try:
            peer = ipaddress.ip_address(request.client.host)
            allowed = [ipaddress.ip_network(n) for n in self.settings.website_bridge_networks.split(",") if n]
            if not (peer.is_loopback or any(peer in network for network in allowed)):
                raise ValueError
            encoded = request.headers.get("x-roro-bridge-assertion", "")
            signature = request.headers.get("x-roro-bridge-signature", "")
            if (len(encoded) > 4096 or not re.fullmatch(r"[A-Za-z0-9_-]+", encoded)
                    or not re.fullmatch(r"[a-f0-9]{64}", signature)
                    or not hmac.compare_digest(signature, hmac.new(self._key().encode(), encoded.encode(), hashlib.sha256).hexdigest())):
                raise ValueError
            claims = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
            now = time.time()
            path = request.scope["path"]
            query = request.scope.get("query_string", b"").decode("ascii")
            if query:
                path += "?" + query
            if (type(claims.get("v")) is not int or claims.get("v") != 1 or claims.get("iss") != "roro-website" or claims.get("aud") != "dj-api"
                    or type(claims.get("iat")) is not int or type(claims.get("exp")) is not int
                    or claims["iat"] > now + 5
                    or not 0 < claims["exp"] - claims["iat"] <= 30
                    or claims.get("method") != request.method or claims.get("path") != path
                    or claims.get("body_sha256") != getattr(request.state, "body_sha256", None)):
                raise ValueError
            for field in ("sub", "sid", "nonce"):
                value = claims.get(field)
                pattern = r"[A-Za-z0-9_-]{16,128}" if field == "nonce" else r"[A-Za-z0-9_-]{1,100}"
                if not isinstance(value, str) or not re.fullmatch(pattern, value):
                    raise ValueError
            with _nonce_lock:
                for nonce in list(_nonces):
                    if _nonces[nonce] <= now:
                        del _nonces[nonce]
                if claims["nonce"] in _nonces:
                    raise ValueError
                # This deadline belongs to the signed transport assertion, not
                # to the website session. A queued request cannot establish
                # logout merely because its thirty-second proof elapsed.
                if claims["exp"] <= now:
                    raise AuthenticationVerificationUnavailableError(
                        "Website access could not be verified. Please retry.")
                if len(_nonces) >= 4096:
                    # A full replay guard is a temporary verification limit,
                    # not evidence that a valid website session ended.
                    raise AuthenticationVerificationUnavailableError(
                        "Website access could not be verified. Please retry.")
                # Retain used nonces for one assertion lifetime beyond expiry
                # so a recently expired replay remains an invalid credential.
                # The existing entry cap keeps this memory bounded.
                _nonces[claims["nonce"]] = claims["exp"] + 30
        except (ValueError, TypeError, KeyError, AttributeError, UnicodeError):
            raise AuthenticationError("Authentication required") from None

        live = self.validate_session(claims["sub"], claims["sid"])
        # Stable namespaced IDs, never email/handle matches. Deliberately invalid
        # password hashes ensure website-only principals cannot use DJ login.
        with self.factory() as db, db.begin():
            if db.bind.dialect.name == "sqlite":
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            identity = db.get(WebsiteIdentityModel, claims["sub"])
            if identity is None:
                identity = WebsiteIdentityModel(subject=claims["sub"], user_id=str(uuid4()))
                db.add(UserModel(id=identity.user_id,
                    username="website_" + hashlib.sha256(claims["sub"].encode()).hexdigest(),
                    password_hash="!website-only"))
                db.flush()
                db.add(identity)
                db.flush()
            user = db.get(UserModel, identity.user_id)
            if not user or user.disabled:
                raise AuthenticationError("Authentication required")
            token_hash = hashlib.sha256(("website-session:" + claims["sub"] + ":" + claims["sid"]).encode()).hexdigest()
            credential = db.get(AuthSessionModel, token_hash)
            expiry = aware(datetime.fromisoformat(live["expires_at"].replace("Z", "+00:00")))
            if not credential:
                credential = AuthSessionModel(token_hash=token_hash, user_id=user.id, client="website",
                    expires_at=expiry, website_subject=claims["sub"], website_session_id=claims["sid"])
                db.add(credential)
            elif credential.revoked_at or credential.user_id != user.id:
                raise AuthenticationError("Authentication required")
            else:
                credential.expires_at = expiry
            return AuthContext(user.id, live["handle"], token_hash, "website", expiry,
                website_subject=claims["sub"], website_session_id=claims["sid"], website_validate=self.validate_session,
                copilot_validate=self._require_enabled)

    def _require_enabled(self):
        if not self.settings.copilot_enabled:
            raise CopilotAccessError("copilot_disabled")

    def validate_session(self, subject, session_id) -> dict:
        started = time.monotonic()
        timing = current_timing()
        timing_started = timing.clock() if timing else None
        status = 0
        outcome, category = "unavailable", "verification_unavailable"
        now = int(time.time())
        try:
            self._require_enabled()
            assertion, signature = encode_assertion(dict(v=1, iss="dj-api", aud="roro-website",
                sub=subject, sid=session_id, iat=now, exp=now + 30, nonce=secrets.token_urlsafe(24)), self._key())
            with (self._client_scope() if self._client_scope is not None
                  else httpx.Client(timeout=2, trust_env=False)) as client:
                response = client.post(self.settings.website_session_url,
                    headers={"x-roro-bridge-assertion": assertion, "x-roro-bridge-signature": signature})
            status = response.status_code
            response.raise_for_status()
            data = response.json()
            # Only a successful, explicit authority denial establishes that a
            # session ended. Timeouts, service errors and malformed proof do not.
            if isinstance(data, dict) and data.get("active") is False:
                outcome, category = "denied", "session_inactive"
                raise AuthenticationError("Sign in again to continue")
            if (data.get("active") is not True or data.get("sub") != subject or data.get("sid") != session_id
                    or not isinstance(data.get("handle"), str) or not 1 <= len(data["handle"]) <= 100
                    or not isinstance(data.get("expires_at"), str)):
                raise ValueError
            if aware(datetime.fromisoformat(data["expires_at"].replace("Z", "+00:00"))) <= utc_now():
                outcome, category = "denied", "session_expired"
                raise AuthenticationError("Sign in again to continue")
            policy = data.get("copilot")
            if policy is None:
                if self.settings.beta_website_auth_required or self.settings.copilot_public_signed_in:
                    raise ValueError
            else:
                if (not isinstance(policy, dict) or any(type(policy.get(key)) is not bool
                        for key in ("enabled", "beta_required", "approved"))
                        or self.settings.beta_website_auth_required and not policy["beta_required"]
                        or self.settings.copilot_public_signed_in and policy["beta_required"]):
                    raise ValueError
                if not policy["enabled"]:
                    raise CopilotAccessError("copilot_disabled")
                if not policy["approved"]:
                    raise CopilotAccessError("beta_not_approved")
            outcome, category = "accepted", "none"
            return data
        except CopilotAccessError as exc:
            outcome, category = "access_denied", exc.code
            raise
        except (httpx.HTTPError, ValueError, TypeError, KeyError, AttributeError):
            raise AuthenticationVerificationUnavailableError("Website access could not be verified. Please retry.") from None
        finally:
            if timing:
                timing.record("website_verification", timing.clock() - timing_started)
            logger.info("dj.auth_verification", extra={**timing_correlation(), "outcome": outcome, "status": status,
                "duration_ms": round((time.monotonic() - started) * 1000, 2), "failure_category": category})

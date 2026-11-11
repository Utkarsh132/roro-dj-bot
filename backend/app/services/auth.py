"""Invite-only password login and revocable opaque sessions.

Only random tokens are issued. The database stores their SHA256 digest, never
the bearer/cookie credential. Argon2id is provided by argon2-cffi, not custom
password cryptography. Browser CSRF values are separate from bearer secrets.
"""
from dataclasses import dataclass
from typing import Callable
from datetime import datetime, timedelta, timezone
import hashlib
import re
import secrets
from uuid import uuid4

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import select, update

from app.db.models import AuthSessionModel, UserModel, utc_now
from app.services.exceptions import AuthenticationError

PASSWORD_HASHER = PasswordHasher()
# Match the work performed for unknown and known users; never record raw input.
DUMMY_HASH = PASSWORD_HASHER.hash(secrets.token_urlsafe(32))


def normalize_username(value: str) -> str:
    value = value.strip().casefold()
    if not re.fullmatch(r"[a-z0-9_.@+\-]{3,100}", value):
        raise ValueError("Use 3–100 letters, digits or . _ @ + - for the account name")
    return value


def token_digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def aware(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)


@dataclass(frozen=True)
class AuthContext:
    user_id: str
    username: str
    token_hash: str
    client: str
    expires_at: datetime
    csrf_token: str | None = None
    website_subject: str | None = None
    website_session_id: str | None = None
    website_validate: Callable | None = None
    copilot_validate: Callable | None = None


class LoginRequest(BaseModel):
    username: str = Field(min_length=3, max_length=100)
    password: SecretStr = Field(min_length=1, max_length=1024)
    client: str = Field(default="web", pattern="^(web|native)$")


class AuthService:
    def __init__(self, factory, settings):
        self.factory = factory
        self.settings = settings

    @staticmethod
    def validate_in_transaction(db, context: AuthContext) -> AuthContext:
        if context.copilot_validate:
            context.copilot_validate()
        credential = db.get(AuthSessionModel, context.token_hash)
        user = db.get(UserModel, context.user_id)
        if (credential is None or user is None or user.disabled
                or credential.user_id != context.user_id
                or credential.revoked_at is not None
                or aware(credential.expires_at) <= utc_now()):
            raise AuthenticationError("Sign in again to continue")
        if credential.client == "website":
            if (not context.website_validate or not context.website_subject or not context.website_session_id
                    or credential.website_subject != context.website_subject
                    or credential.website_session_id != context.website_session_id):
                raise AuthenticationError("Sign in again to continue")
            # Website revocation/status is authoritative, including immediately
            # before the atomic accepted-turn save. Failure is closed.
            context.website_validate(context.website_subject, context.website_session_id)
            return context
        if context.client == "website":
            raise AuthenticationError("Authentication required")
        return AuthContext(user.id, user.username, credential.token_hash,
                           credential.client, aware(credential.expires_at), credential.csrf_token,
                           copilot_validate=context.copilot_validate)

    def authorize_copilot(self, client):
        from app.services.exceptions import CopilotAccessError
        if not self.settings.copilot_enabled:
            raise CopilotAccessError("copilot_disabled")
        if (self.settings.beta_website_auth_required or self.settings.copilot_public_signed_in) and client != "website":
            raise CopilotAccessError("website_login_required")

    def authenticate(self, token: str) -> AuthContext:
        if not re.fullmatch(r"[A-Za-z0-9_\-]{43}", token or ""):
            raise AuthenticationError("Authentication required")
        with self.factory() as db:
            credential = db.get(AuthSessionModel, token_digest(token))
            if credential is None:
                raise AuthenticationError("Authentication required")
            user = db.get(UserModel, credential.user_id)
            if user is None:
                raise AuthenticationError("Authentication required")
            return self.validate_in_transaction(db, AuthContext(user.id, user.username,
                credential.token_hash, credential.client, aware(credential.expires_at), credential.csrf_token,
                copilot_validate=lambda: self.authorize_copilot(credential.client)))

    def login(self, username: str, password: str, client: str) -> tuple[AuthContext, str]:
        self.authorize_copilot(client)
        if client not in {"web", "native"}:
            raise AuthenticationError("Invalid account name or password")
        try:
            username = normalize_username(username)
        except ValueError:
            username = ""
        with self.factory() as db:
            user = db.scalar(select(UserModel).where(UserModel.username == username))
            encoded = user.password_hash if user is not None else DUMMY_HASH
            user_id = user.id if user else None
        try:
            verified = PASSWORD_HASHER.verify(encoded, password)
        except (VerificationError, InvalidHashError):
            verified = False
        # Hash work runs outside the write transaction. Re-check the verified
        # hash under the same SQLite lock used by administrative recovery, so a
        # concurrent reset/disable cannot issue a credential for the old hash.
        with self.factory() as db, db.begin():
            if db.bind.dialect.name == "sqlite":
                db.connection().exec_driver_sql("BEGIN IMMEDIATE")
            user = db.get(UserModel, user_id) if user_id else None
            if not verified or user is None or user.disabled or user.password_hash != encoded:
                raise AuthenticationError("Invalid account name or password")
            if PASSWORD_HASHER.check_needs_rehash(encoded):
                user.password_hash = PASSWORD_HASHER.hash(password)
            token = secrets.token_urlsafe(32)
            expires = utc_now() + timedelta(hours=self.settings.auth_session_hours)
            csrf = secrets.token_urlsafe(32) if client == "web" else None
            credential = AuthSessionModel(token_hash=token_digest(token), user_id=user.id,
                client=client, csrf_token=csrf, expires_at=expires)
            db.add(credential)
            return AuthContext(user.id, user.username, credential.token_hash, client, expires, csrf,
                copilot_validate=lambda: self.authorize_copilot(client)), token

    def revoke(self, context: AuthContext):
        with self.factory() as db, db.begin():
            db.execute(update(AuthSessionModel).where(AuthSessionModel.token_hash == context.token_hash,
                AuthSessionModel.user_id == context.user_id).values(revoked_at=utc_now()))

    def create_user(self, username: str, password: str) -> str:
        username = normalize_username(username)
        if not 12 <= len(password) <= 1024:
            raise ValueError("Use a unique password of 12–1024 characters")
        user_id = str(uuid4())
        encoded = PASSWORD_HASHER.hash(password)
        with self.factory() as db, db.begin():
            if db.scalar(select(UserModel).where(UserModel.username == username)):
                raise ValueError("Account already exists")
            db.add(UserModel(id=user_id, username=username, password_hash=encoded))
        return user_id

    @staticmethod
    def public(context: AuthContext, token: str | None = None) -> dict:
        return {"user": {"id": context.user_id, "username": context.username},
                "expires_at": aware(context.expires_at).isoformat(),
                "csrf_token": context.csrf_token,
                "access_token": token if context.client == "native" else None,
                "token_type": "bearer" if context.client == "native" else None}

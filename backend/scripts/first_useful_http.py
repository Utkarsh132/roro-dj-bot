"""Sequential local synthetic HTTP diagnostics, never browser/SLO evidence.

Uses existing website sessions from an owner-only fixture. Backend probes use
the same bound HMAC transport as the website, and the backend still verifies
the live website session. No account creation, login replacement, cache reset,
automatic retry, provider-setting change or history insertion is performed.
Detailed synthetic traces and session identifiers stay outside source control.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import copy
from datetime import datetime, timezone
import hashlib
import hmac
import json
import math
import os
from pathlib import Path
import re
import secrets
import statistics
import time
from uuid import uuid4

import httpx

from first_useful_latency import CASES, host_snapshot, private_json, require_loopback


SAFE_ID = re.compile(r"[A-Za-z0-9_-]{1,100}\Z")
SAFE_REQUEST_ID = re.compile(r"(?:[a-fA-F0-9]{32}|[a-fA-F0-9-]{36})\Z")
PROXY_STAGES = {"proxy_auth", "proxy_body", "proxy_authorization", "upstream_headers", "proxy_headers_total"}


def utc() -> str:
    return datetime.now(timezone.utc).isoformat()


def load_private(path: Path) -> dict:
    if path.is_symlink() or not path.is_file() or path.stat().st_mode & 0o077:
        raise ValueError("Private fixture/environment must be an owner-only regular file")
    if path.stat().st_uid != os.getuid():
        raise ValueError("Private fixture/environment must belong to the current user")
    if path.resolve().is_relative_to(Path(__file__).resolve().parents[2]):
        raise ValueError("Private fixture/environment must stay outside runtime source")
    value = json.loads(path.read_text())
    if not isinstance(value, dict):
        raise ValueError("Private fixture/environment must contain an object")
    return value


def fixture_session(fixture: dict, account_index: int) -> dict:
    sessions = fixture.get("sessions")
    if not isinstance(sessions, list) or not 0 <= account_index < len(sessions):
        raise ValueError("A real disposable website session is required in the private fixture")
    session = sessions[account_index]
    identity = session.get("identity", {}) if isinstance(session, dict) else {}
    if (not isinstance(identity, dict) or any(not isinstance(identity.get(name), str)
            or not SAFE_ID.fullmatch(identity[name]) for name in ("userId", "sessionId"))):
        raise ValueError("Disposable website identity is missing or malformed")
    accounts = fixture.get("accounts", [])
    if (not isinstance(accounts, list) or account_index >= len(accounts) or not isinstance(accounts[account_index], dict)
            or accounts[account_index].get("id") != identity["userId"]):
        raise ValueError("Website session must belong to the selected disposable fixture account")
    cookies, csrf = session.get("cookies"), session.get("csrf")
    if (not isinstance(cookies, dict) or not isinstance(csrf, str) or not csrf
            or not isinstance(cookies.get("roro_session"), str) or not cookies["roro_session"]
            or cookies.get("roro_csrf") != csrf):
        raise ValueError("Disposable website session and matching CSRF cookies are required")
    if any(not isinstance(k, str) or not isinstance(v, str) or "\r" in v or "\n" in v
           for k, v in cookies.items()):
        raise ValueError("Malformed private fixture cookies")
    return session


def signed_headers(identity: dict, method: str, path: str, body: bytes, key: str,
                   *, now: int | None = None) -> dict[str, str]:
    """Bind each fresh, short assertion to the exact request bytes and path."""
    now = int(time.time()) if now is None else now
    claims = {"v": 1, "iss": "roro-website", "aud": "dj-api", "sub": identity["userId"],
              "sid": identity["sessionId"], "iat": now, "exp": now + 30,
              "nonce": secrets.token_hex(16), "method": method, "path": path,
              "body_sha256": hashlib.sha256(body).hexdigest()}
    encoded = base64.urlsafe_b64encode(json.dumps(claims, separators=(",", ":")).encode()).decode().rstrip("=")
    return {"x-roro-bridge-assertion": encoded,
            "x-roro-bridge-signature": hmac.new(key.encode(), encoded.encode(), hashlib.sha256).hexdigest()}


def proxy_timings(header: str | None) -> dict[str, float]:
    """Ignore arbitrary descriptions, unknown names and malformed durations."""
    values = {}
    for metric in (header or "").split(","):
        parts = metric.strip().split(";")
        name = parts[0].strip()
        if name not in PROXY_STAGES:
            continue
        for parameter in parts[1:]:
            match = re.fullmatch(r"\s*dur\s*=\s*(\d+(?:\.\d+)?)\s*", parameter)
            if match and math.isfinite(value := float(match[1])) and 0 <= value <= 600_000:
                values[name + "_ms"] = value
    return values


def nearest_rank(values: list[float], percentile: float) -> float | None:
    if not values:
        return None
    return sorted(values)[max(0, math.ceil(len(values) * percentile) - 1)]


def summarize(samples: list[dict]) -> dict:
    first = [s["first_delta_ms"] for s in samples if isinstance(s.get("first_delta_ms"), (int, float))]
    completion = [s["total_ms"] for s in samples if s.get("accepted")]
    return {"sample_count": len(samples), "accepted": sum(bool(s.get("accepted")) for s in samples),
            "failures": sum(not s.get("accepted", False) for s in samples),
            "retries": sum(s.get("retry_count", 0) for s in samples),
            "first_delta_sample_count": len(first),
            "first_delta_p50_ms": statistics.median(first) if first else None,
            "first_delta_p95_ms": nearest_rank(first, .95),
            "first_delta_observed_max_ms": max(first) if first else None,
            "accepted_completion_p50_ms": statistics.median(completion) if completion else None,
            "accepted_completion_p95_ms": nearest_rank(completion, .95),
            "accepted_completion_observed_max_ms": max(completion) if completion else None,
            "browser_visibility_measured": False, "slo_success_claimed": False,
            "percentile_method": "p50: sample median; p95: nearest rank; small-sample p95 is exploratory"}


async def timed_ndjson(response: httpx.Response, sample: dict, started: float):
    """Distinguish first delivered body chunk from a complete parsed frame.

    HTTPX chunks are application-level body chunks, not network packets. A
    bounded byte buffer permits UTF-8 characters/frames split across chunks.
    """
    pending = b""
    async for chunk in response.aiter_bytes():
        if not chunk:
            continue
        elapsed = round((time.perf_counter() - started) * 1000, 3)
        if sample["first_chunk_ms"] is None:
            sample["first_chunk_ms"] = elapsed
        pending += chunk
        if len(pending) > 1024 * 1024:
            raise ValueError("Diagnostic frame buffer bound exceeded")
        while b"\n" in pending:
            line, pending = pending.split(b"\n", 1)
            if line.strip():
                yield line, elapsed
    if pending.strip():
        yield pending, round((time.perf_counter() - started) * 1000, 3)


class LocalProbe:
    def __init__(self, surface: str, website_origin: str, api_origin: str, session: dict, key: str):
        self.surface, self.website_origin, self.api_origin = surface, website_origin, api_origin
        self.session, self.key = session, key

    def endpoint(self, path: str) -> str:
        return (self.website_origin + "/api/dj-bot" if self.surface == "website" else self.api_origin) + path

    def headers(self, method: str, path: str, body: bytes = b"") -> dict[str, str]:
        headers = {"Origin": self.website_origin if self.surface == "website" else self.api_origin}
        if self.surface == "website":
            headers["x-roro-csrf"] = self.session["csrf"]
        else:
            headers.update(signed_headers(self.session["identity"], method, path, body, self.key))
        return headers

    async def readback(self, client: httpx.AsyncClient, identifier: str) -> dict:
        path = "/api/v1/sessions/" + identifier
        try:
            response = await client.get(self.endpoint(path), headers=self.headers("GET", path))
            result = {"status": response.status_code}
            if response.status_code == 200:
                result["session"] = response.json()
                result["message_count"] = len(result["session"].get("messages", []))
            return result
        except (httpx.HTTPError, ValueError):
            return {"failure_category": "readback_unavailable"}

    async def sample(self, client: httpx.AsyncClient, case_name: str, trial: int,
                     message: str | None = None, existing_session: str | None = None) -> dict:
        case = copy.deepcopy(CASES[case_name])
        history = case.pop("history", [])
        if history and not existing_session:
            return {"trial": trial, "case": case_name, "accepted": False,
                    "failure_category": "history_fixture_required", "request_sent": False}
        identifier = existing_session or "latency-http-" + uuid4().hex
        if not re.fullmatch(r"[A-Za-z0-9_-]{3,100}", identifier):
            raise ValueError("Malformed synthetic conversation identifier")
        prior = await self.readback(client, identifier) if existing_session else None
        if existing_session and (prior.get("status") != 200 or prior.get("message_count", 0) < 2):
            return {"trial": trial, "case": case_name, "accepted": False,
                    "failure_category": "owned_history_fixture_unavailable", "request_sent": False}
        if message is not None:
            case["message"] = message
        payload = {"session_id": identifier, "client_turn_id": str(uuid4()), **case}
        body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode()
        path = "/api/v1/chat/stream"
        sample = {"trial": trial, "case": case_name, "session_id": identifier,
                  "client_turn_id": payload["client_turn_id"], "request": payload,
                  "request_sha256": hashlib.sha256(body).hexdigest(),
                  "started_at_utc": utc(), "host_before": host_snapshot(),
                  "headers_ms": None, "first_delta_ms": None, "first_chunk_ms": None,
                  "first_frame_ms": None,
                  "done_ms": None, "accepted": False, "events": [], "delta_text": "",
                  "done_count": 0, "stream_closed": False, "retry_count": 0, "request_sent": False}
        if prior:
            sample["prior_readback"] = prior
        start = time.perf_counter()
        captured_bytes = 0
        try:
            sample["request_sent"] = True
            async with client.stream("POST", self.endpoint(path), content=body,
                                     headers={**self.headers("POST", path, body),
                                              "Content-Type": "application/json", "Accept": "application/x-ndjson"}) as response:
                sample["status"] = response.status_code
                sample["headers_ms"] = round((time.perf_counter() - start) * 1000, 3)
                request_id = response.headers.get("x-roro-request-id", "")
                if SAFE_REQUEST_ID.fullmatch(request_id):
                    sample["http_request_id"] = request_id
                sample["proxy_timings"] = proxy_timings(response.headers.get("server-timing"))
                if response.status_code != 200:
                    sample["failure_category"] = "http_" + str(response.status_code)
                    # No arbitrary service error body or headers are retained
                    # or eagerly buffered. The response context closes it.
                else:
                    async for line, elapsed in timed_ndjson(response, sample, start):
                        captured_bytes += len(line)
                        if captured_bytes > 2 * 1024 * 1024:
                            raise ValueError("Diagnostic stream capture bound exceeded")
                        if sample["first_frame_ms"] is None:
                            sample["first_frame_ms"] = elapsed
                        event = json.loads(line)
                        if not isinstance(event, dict):
                            raise ValueError("Malformed diagnostic event")
                        sample["events"].append({"at_ms": elapsed, "event": event})
                        if len(sample["events"]) > 4096:
                            raise ValueError("Diagnostic event bound exceeded")
                        kind = event.get("type")
                        if kind == "delta" and isinstance(event.get("text"), str) and event["text"]:
                            sample["first_delta_ms"] = sample["first_delta_ms"] if sample["first_delta_ms"] is not None else elapsed
                            sample["delta_text"] += event["text"]
                        elif kind in {"reset", "replacement"}:
                            sample["delta_text"] = ""
                            sample["first_delta_ms"] = None
                        elif kind == "done":
                            sample["done_count"] += 1
                            sample["done_ms"] = elapsed
                            sample["response"] = event.get("response")
                        elif kind in {"error", "auth_error"}:
                            sample["failure_category"] = "typed_stream_error"
                    sample["stream_closed"] = True
        except (httpx.HTTPError, ValueError, TypeError):
            sample["failure_category"] = "transport_or_stream_decoding"
            # Closing transport does not establish that native work stopped.
            sample["engine_settled"] = False
        sample["total_ms"] = round((time.perf_counter() - start) * 1000, 3)
        sample["host_after"] = host_snapshot()
        final = sample.get("response")
        if (not sample.get("failure_category") and sample["stream_closed"] and sample["done_count"] == 1
                and isinstance(final, dict) and isinstance(final.get("reply"), str) and final["reply"].strip()
                and sample["delta_text"] == final["reply"]):
            performance = final.get("performance", {})
            quality = final.get("quality", {})
            retry_count = quality.get("retry_count", 0) if isinstance(quality, dict) else 0
            sample["retry_count"] = retry_count if type(retry_count) is int and 0 <= retry_count <= 16 else 0
            if isinstance(performance, dict) and performance.get("output_truncated"):
                sample["failure_category"] = "truncated_candidate"
            else:
                sample["accepted"] = True
        elif not sample.get("failure_category"):
            sample["failure_category"] = "incomplete_or_inconsistent_stream"
        sample["stored_readback"] = await self.readback(client, identifier)
        restored = sample["stored_readback"].get("session", {})
        messages = restored.get("messages", []) if isinstance(restored, dict) else []
        expected = (prior.get("message_count", 0) if prior else 0) + 2
        sample["expected_message_count"] = expected
        sample["exactly_one_saved_turn"] = (sample["stored_readback"].get("status") == 200
            and len(messages) == expected and len(messages) >= 2
            and messages[-2].get("role") == "user" and messages[-2].get("content") == payload["message"]
            and messages[-1].get("role") == "assistant" and isinstance(final, dict)
            and messages[-1].get("content") == final.get("reply"))
        if sample["accepted"] and not sample["exactly_one_saved_turn"]:
            sample["accepted"] = False
            sample["failure_category"] = "accepted_readback_mismatch"
        return sample


async def run(args):
    api_origin = require_loopback(args.api_origin, 8000)
    website_origin = require_loopback(args.website_origin, 3000)
    supplied_output = Path(args.output)
    output = supplied_output.resolve()
    if output.is_relative_to(Path(__file__).resolve().parents[2]) or supplied_output.is_symlink():
        raise ValueError("Detailed synthetic traces must stay outside runtime source")
    if output.exists() and (not output.is_file() or output.stat().st_mode & 0o077
                            or output.stat().st_uid != os.getuid()):
        raise ValueError("Existing diagnostic output must be an owner-only file")
    fixture = load_private(args.fixture)
    session = fixture_session(fixture, args.account_index)
    environment = load_private(args.env_file)
    if any(not name.startswith("RORODJ_") or not isinstance(value, str) for name, value in environment.items()):
        raise ValueError("Unexpected local environment entry")
    key = environment.get("RORODJ_WEBSITE_BRIDGE_SECRET", "")
    if len(key) < 32:
        raise ValueError("A valid protected website bridge key is required")
    probe = LocalProbe(args.surface, website_origin, api_origin, session, key)
    report = {"schema_version": 1, "label": args.label, "condition": args.condition,
              "surface": args.surface, "case": args.case, "started_at_utc": utc(),
              "browser_visibility_measured": False, "slo_success_claimed": False,
              "model_settings_changed": False, "samples": [],
              "method": "Sequential real website-authorized HTTP requests; fresh synthetic conversation per trial unless explicit owned history session; no automatic retries.",
              "cache_warning": "Repeated inputs can fully prime the model cache; compare provider cached tokens and vary/rotate tasks before claiming representative performance."}
    private_json(output, report)
    cookies = session["cookies"] if args.surface == "website" else None
    async with httpx.AsyncClient(timeout=httpx.Timeout(240, connect=5), trust_env=False,
                                 follow_redirects=False, cookies=cookies) as client:
        for trial in range(1, args.repeat + 1):
            ready = await client.get(api_origin + "/ready")
            if ready.json().get("capacity", {}).get("active") != 0:
                report["stopped_category"] = "existing_application_work_active"
                break
            sample = await probe.sample(client, args.case, trial, args.message, args.session_id)
            report["samples"].append(sample)
            report["summary"] = summarize(report["samples"])
            private_json(output, report)
            print(json.dumps({name: sample.get(name) for name in (
                "trial", "status", "headers_ms", "first_delta_ms", "done_ms", "total_ms",
                "accepted", "retry_count", "failure_category", "exactly_one_saved_turn")}), flush=True)
            if not sample.get("accepted"):
                report["stopped_category"] = "failed_sample_no_automatic_retry"
                break
    report["completed_at_utc"] = utc()
    report["summary"] = summarize(report["samples"])
    private_json(output, report)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--surface", choices=("backend", "website"), required=True)
    parser.add_argument("--fixture", type=Path, required=True)
    parser.add_argument("--env-file", type=Path, required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--label", required=True)
    parser.add_argument("--condition", required=True)
    parser.add_argument("--case", choices=CASES, default="short_creative")
    parser.add_argument("--repeat", type=int, choices=range(1, 101), default=3)
    parser.add_argument("--account-index", type=int, choices=(0, 1), default=0)
    parser.add_argument("--message", help="Exact synthetic prompt override; supplied role/Studio state are preserved")
    parser.add_argument("--session-id", help="Explicit existing owned synthetic history conversation; no automatic seeding")
    parser.add_argument("--api-origin", default="http://127.0.0.1:8000")
    parser.add_argument("--website-origin", default="http://localhost:3000")
    args = parser.parse_args()
    if args.message is not None and not 1 <= len(args.message.strip()) <= 8000:
        parser.error("Synthetic message must contain 1..8000 characters")
    try:
        asyncio.run(run(args))
    except (ValueError, OSError, httpx.HTTPError):
        # CLI diagnostics never echo credentials, private environment or bodies.
        parser.exit(1, "Local diagnostic preflight or transport failed; no automatic retry was attempted.\n")


if __name__ == "__main__":
    main()

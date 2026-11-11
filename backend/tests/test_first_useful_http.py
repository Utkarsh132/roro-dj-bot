"""Loopback/authentication and honest completion boundaries; no live services."""
import base64
import hashlib
import hmac
import importlib.util
import json
from pathlib import Path
import sys

import httpx
import pytest

SCRIPTS = Path(__file__).parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
spec = importlib.util.spec_from_file_location("first_useful_http", SCRIPTS / "first_useful_http.py")
b = importlib.util.module_from_spec(spec)
spec.loader.exec_module(b)
sys.path.remove(str(SCRIPTS))

SESSION = {"identity": {"userId": "synthetic-user", "sessionId": "synthetic-session"},
           "cookies": {"roro_session": "synthetic-cookie", "roro_csrf": "synthetic-csrf"},
           "csrf": "synthetic-csrf"}
KEY = "synthetic-bridge-key-for-an-isolated-mock"


def test_assertion_binds_exact_body_path_identity_and_expiry_with_fresh_nonce():
    headers = b.signed_headers(SESSION["identity"], "POST", "/api/v1/chat/stream", b'{"x":1}', KEY, now=100)
    encoded = headers["x-roro-bridge-assertion"]
    claims = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
    assert claims == {"v": 1, "iss": "roro-website", "aud": "dj-api", "sub": "synthetic-user",
                      "sid": "synthetic-session", "iat": 100, "exp": 130, "nonce": claims["nonce"],
                      "method": "POST", "path": "/api/v1/chat/stream", "body_sha256": hashlib.sha256(b'{"x":1}').hexdigest()}
    assert hmac.compare_digest(headers["x-roro-bridge-signature"], hmac.new(KEY.encode(), encoded.encode(), hashlib.sha256).hexdigest())
    assert b.signed_headers(SESSION["identity"], "GET", "/api/v1/sessions", b"", KEY)["x-roro-bridge-assertion"] != encoded
    assert "cookie" not in headers and "authorization" not in headers


def test_fixture_requires_selected_disposable_account_ownership_and_csrf():
    fixture = {"accounts": [{"id": "synthetic-user"}], "sessions": [SESSION]}
    assert b.fixture_session(fixture, 0) == SESSION
    for broken in ({**fixture, "accounts": [{"id": "unrelated-user"}]},
                   {**fixture, "sessions": [{**SESSION, "csrf": "wrong"}]}, {"accounts": fixture["accounts"]}):
        with pytest.raises(ValueError):
            b.fixture_session(broken, 0)


@pytest.mark.parametrize("origin", ["https://example.test:8000", "http://example.test:8000", "http://127.0.0.1:8001",
                                    "http://127.0.0.1:8000/a", "http://x:y@127.0.0.1:8000"])
def test_only_exact_loopback_service_origins_are_allowed(origin):
    with pytest.raises(ValueError):
        b.require_loopback(origin, 8000)


def test_only_allowlisted_finite_proxy_duration_numbers_are_kept():
    assert b.proxy_timings('proxy_auth;dur=2.5;desc="private",unknown;dur=4,proxy_body;dur=-2,upstream_headers;dur=12,proxy_authorization;dur=NaN') == {
        "proxy_auth_ms": 2.5, "upstream_headers_ms": 12.0}


def test_failures_remain_in_denominator_and_small_sample_p95_is_maximum():
    samples = [{"accepted": True, "first_delta_ms": n, "total_ms": n + 10, "retry_count": 0} for n in [100, 200, 300]]
    samples.append({"accepted": False, "failure_category": "missing_done"})
    result = b.summarize(samples)
    assert (result["sample_count"], result["accepted"], result["failures"]) == (4, 3, 1)
    assert result["first_delta_p50_ms"] == 200 and result["first_delta_p95_ms"] == 300
    assert result["slo_success_claimed"] is False and result["browser_visibility_measured"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("problem", [None, "missing_done", "changed_reply", "missing_readback", "truncated", "duplicate_done"])
async def test_acceptance_requires_terminal_stream_and_exact_owned_readback(monkeypatch, problem):
    monkeypatch.setattr(b, "host_snapshot", lambda: {})
    prompt, reply = "Synthetic creative request", "A complete synthetic answer."
    def handle(request):
        if request.method == "POST":
            assert request.headers.get("x-roro-bridge-signature")
            assert request.headers.get("cookie") is None
            response = {"reply": reply, "quality": {"retry_count": 1}, "performance": {"output_truncated": int(problem == "truncated")}}
            events = [{"type": "status", "stage": "generating"}, {"type": "delta", "text": reply}]
            if problem != "missing_done":
                events.append({"type": "done", "response": response})
            if problem == "duplicate_done":
                events.append(events[-1])
            if problem == "changed_reply":
                response["reply"] = "A different final answer."
            return httpx.Response(200, content="\n".join(json.dumps(e) for e in events), headers={"X-Roro-Request-ID": "a" * 32,
                "Server-Timing": "proxy_auth;dur=1.3", "Set-Cookie": "private=not-recorded"})
        if problem == "missing_readback":
            return httpx.Response(503)
        return httpx.Response(200, json={"messages": [{"role": "user", "content": prompt}, {"role": "assistant", "content": reply}]})
    probe = b.LocalProbe("backend", "http://localhost:3000", "http://127.0.0.1:8000", SESSION, KEY)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
        sample = await probe.sample(client, "short_creative", 1, prompt)
    assert sample["accepted"] is (problem is None)
    assert sample["first_delta_ms"] is not None and sample["first_chunk_ms"] <= sample["first_delta_ms"]
    assert sample["http_request_id"] == "a" * 32
    assert "Set-Cookie" not in sample
    if problem is None:
        assert sample["exactly_one_saved_turn"] and sample["retry_count"] == 1
    else:
        assert sample["failure_category"]


@pytest.mark.asyncio
async def test_history_is_not_silently_benchmarked_without_meaningful_owned_history():
    called = []
    probe = b.LocalProbe("website", "http://localhost:3000", "http://127.0.0.1:8000", SESSION, KEY)
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: called.append(r))) as client:
        sample = await probe.sample(client, "history", 1)
    assert sample["failure_category"] == "history_fixture_required"
    assert not sample["request_sent"] and not called


def test_surface_authentication_remains_separate():
    website = b.LocalProbe("website", "http://localhost:3000", "http://127.0.0.1:8000", SESSION, KEY)
    headers = website.headers("POST", "/api/v1/chat/stream", b"{}")
    assert headers == {"Origin": "http://localhost:3000", "x-roro-csrf": "synthetic-csrf"}
    assert website.endpoint("/api/v1/chat/stream") == "http://localhost:3000/api/dj-bot/api/v1/chat/stream"


@pytest.mark.asyncio
async def test_body_chunks_are_distinct_from_complete_frames_and_utf8_may_be_split():
    class SplitBody(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'{"type":"delta","text":"caf\xc3'
            yield b'\xa9"}\n'
            yield b'{"type":"done"}\n'
    sample = {"first_chunk_ms": None}
    frames = [json.loads(line) async for line, _ in b.timed_ndjson(httpx.Response(200, stream=SplitBody()), sample, b.time.perf_counter())]
    assert frames == [{"type": "delta", "text": "café"}, {"type": "done"}]
    assert sample["first_chunk_ms"] is not None

import asyncio
import json
import math
import re
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.middleware.request_limits import RequestBodyLimitMiddleware
from app.middleware.request_timing import RequestTimingMiddleware
from app.services.request_timing import (
    MARKS, STAGES, RequestTiming, _current, current_timing, mark_timing,
    timing_correlation, timing_snapshot, timing_stage,
)


class Clock:
    value = 10.0

    def __call__(self):
        return self.value


def test_bounded_numeric_spans_marks_and_nonadditive_elapsed():
    clock = Clock()
    timing = RequestTiming(clock=clock)
    token = _current.set(timing)
    try:
        with timing_stage("authentication"):
            clock.value += .01
            with timing_stage("website_verification"):
                clock.value += .02
        mark_timing("entry_to_provider_submit")
        clock.value += .01
        mark_timing("entry_to_provider_submit")
        timing.record("authentication", float("nan"))
        timing.record("authentication", -1)
        values = timing_snapshot()
        assert values["api_authentication_ms"] == 30
        assert values["api_website_verification_ms"] == 20
        assert values["api_entry_to_provider_submit_ms"] == 30
        assert values["api_elapsed_ms"] == 40
        assert values["api_authentication_count"] == 1
        assert all(isinstance(value, (int, float)) and math.isfinite(value) for value in values.values())
        assert set(values) <= {f"api_{stage}_{suffix}" for stage in STAGES for suffix in ("ms", "count")} | {
            f"api_{mark}_ms" for mark in MARKS} | {"api_elapsed_ms"}
        with pytest.raises(ValueError):
            timing.record("private prompt contents", 1)
        with pytest.raises(ValueError):
            timing.mark("private conversation")
        assert re.fullmatch(r"[a-f0-9]{32}", timing_correlation()["request_id"])
    finally:
        _current.reset(token)
    assert current_timing() is None
    assert timing_snapshot() == {} and timing_correlation() == {}


@pytest.mark.asyncio
async def test_spans_record_failure_and_cancel_and_propagate_to_owned_threads():
    timing = RequestTiming()
    token = _current.set(timing)
    try:
        def threaded():
            assert current_timing() is timing
            with timing_stage("history_load"):
                pass
        await asyncio.to_thread(threaded)
        with pytest.raises(RuntimeError), timing_stage("authorization"):
            raise RuntimeError("synthetic failure")
        with pytest.raises(asyncio.CancelledError), timing_stage("audio_preflight"):
            raise asyncio.CancelledError
        values = timing.snapshot()
        for stage in ("history_load", "authorization", "audio_preflight"):
            assert values[f"api_{stage}_count"] == 1
    finally:
        _current.reset(token)


def scope(path="/api/v1/chat"):
    return {"type": "http", "path": path, "headers": [(b"x-roro-request-id", b"caller-private-id")]}


async def unused_receive():
    raise AssertionError("No request body is needed")


@pytest.mark.asyncio
async def test_middleware_concurrent_contexts_replace_untrusted_id_and_never_log_content(monkeypatch):
    import app.middleware.request_timing as module
    logs, contexts, sent = [], [], []
    monkeypatch.setattr(module.logger, "info", lambda event, **kw: logs.append((event, kw["extra"])))

    async def application(scope, receive, send):
        timing = current_timing()
        contexts.append(timing)
        await asyncio.sleep(0)
        assert current_timing() is timing
        with timing_stage("history_load"):
            pass
        await send({"type": "http.response.start", "status": 200,
                    "headers": [(b"x-roro-request-id", b"another-private-id")]})
        await send({"type": "http.response.body", "body": b"private synthetic response"})

    async def send(message):
        sent.append(message)

    middleware = RequestTimingMiddleware(application)
    await asyncio.gather(middleware(scope(), unused_receive, send), middleware(scope(), unused_receive, send))
    assert current_timing() is None
    assert contexts[0].request_id != contexts[1].request_id
    for message in [item for item in sent if item["type"] == "http.response.start"]:
        headers = [value.decode() for key, value in message["headers"] if key == b"x-roro-request-id"]
        assert len(headers) == 1 and headers[0] in {context.request_id for context in contexts}
    assert len(logs) == 2
    for _, record in logs:
        assert record["outcome"] == "completed"
        assert record["performance"]["api_history_load_count"] == 1
        assert record["performance"]["api_response_first_body_ms"] >= 0
        assert record["performance"]["api_total_ms"] >= record["performance"]["api_response_headers_ms"]
        assert "private" not in json.dumps(record)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [RuntimeError, asyncio.CancelledError])
async def test_middleware_resets_context_and_logs_failed_or_cancelled_request(monkeypatch, failure):
    import app.middleware.request_timing as module
    logs = []
    monkeypatch.setattr(module.logger, "info", lambda event, **kw: logs.append(kw["extra"]))

    async def application(*args):
        assert current_timing() is not None
        raise failure("synthetic private text")

    with pytest.raises(failure):
        await RequestTimingMiddleware(application)(scope(), unused_receive, unused_receive)
    assert current_timing() is None
    assert logs[0]["outcome"] == ("cancelled" if failure is asyncio.CancelledError else "failed")
    assert "synthetic private text" not in json.dumps(logs)


@pytest.mark.asyncio
async def test_middleware_excludes_health_and_marks_http_errors(monkeypatch):
    import app.middleware.request_timing as module
    logs = []
    monkeypatch.setattr(module.logger, "info", lambda event, **kw: logs.append(kw["extra"]))

    async def application(scope, receive, send):
        assert (current_timing() is not None) == scope["path"].startswith("/api/v1/")
        await send({"type": "http.response.start", "status": 503, "headers": []})

    async def send(message):
        pass

    middleware = RequestTimingMiddleware(application)
    await middleware(scope("/health"), unused_receive, send)
    assert not logs
    await middleware(scope(), unused_receive, send)
    assert logs[0]["outcome"] == "http_error" and logs[0]["status"] == 503


@pytest.mark.asyncio
@pytest.mark.parametrize("termination", ["oversize", "disconnect", "timeout", "cancel", "error", "success"])
async def test_body_transfer_timings_include_unsuccessful_transfers(termination):
    clock = Clock()
    timing = RequestTiming(clock=clock)
    token = _current.set(timing)
    sent, called = [], []

    async def receive():
        clock.value += .01
        if termination == "disconnect":
            return {"type": "http.disconnect"}
        if termination == "timeout":
            raise TimeoutError
        if termination == "cancel":
            raise asyncio.CancelledError
        if termination == "error":
            raise RuntimeError("transfer failed")
        return {"type": "http.request", "body": b"12345" if termination == "oversize" else b"12", "more_body": False}

    async def application(scope, receive, send):
        called.append((await receive())["body"])

    async def send(message):
        sent.append(message)

    settings = SimpleNamespace(json_body_limit_bytes=4, max_upload_mb=1,
                               multipart_overhead_bytes=10, body_read_timeout_seconds=1)
    middleware = RequestBodyLimitMiddleware(application, settings)
    try:
        if termination in {"cancel", "error"}:
            with pytest.raises(asyncio.CancelledError if termination == "cancel" else RuntimeError):
                await middleware(scope(), receive, send)
        else:
            await middleware(scope(), receive, send)
        assert timing.snapshot()["api_body_read_ms"] == 10
        assert timing.snapshot()["api_body_read_count"] == 1
        assert called == ([b"12"] if termination == "success" else [])
        if termination in {"oversize", "timeout"}:
            assert sent[0]["status"] == (413 if termination == "oversize" else 408)
    finally:
        _current.reset(token)


@pytest.mark.parametrize("streaming", [False, True])
def test_actual_chat_response_carries_one_correlated_safe_id_and_numeric_stages(monkeypatch, streaming):
    import app.services.chat_orchestrator as module

    class Provider:
        name = "synthetic"

        async def stream(self, *args):
            yield "Contrast makes a melody easier to follow."

    monkeypatch.setattr(module, "get_provider", lambda _: Provider())
    with TestClient(app) as client:
        result = client.post("/api/v1/chat" + ("/stream" if streaming else ""),
            headers={"X-Roro-Request-ID": "caller-private-id"},
            json={"session_id": "timing-transport", "message": "Explain contrast in a melody.", "web": False})
    assert result.status_code == 200
    request_id = result.headers["X-Roro-Request-ID"]
    assert re.fullmatch(r"[a-f0-9]{32}", request_id)
    answer = ([json.loads(line) for line in result.text.splitlines()][-1]["response"]
              if streaming else result.json())
    assert answer["quality"]["request_id"] == request_id
    metrics = answer["performance"]
    for stage in ("body_read", "authorization", "admission", "history_load"):
        assert metrics[f"api_{stage}_ms"] >= 0
        assert metrics[f"api_{stage}_count"] == 1
    assert metrics["api_entry_to_first_delta_ms"] <= metrics["api_elapsed_ms"]
    assert metrics["api_entry_to_acceptance_ms"] <= metrics["api_elapsed_ms"]
    assert all(isinstance(value, (int, float)) for value in metrics.values())


@pytest.mark.asyncio
async def test_provider_timing_marks_observe_headers_and_content_without_changing_payload(monkeypatch):
    from app.config import Settings
    from app.schemas import CreativeProfile
    from app.services.chat import MLXProvider
    from app.services.memory import Session

    real_client = httpx.AsyncClient
    transport = httpx.MockTransport(lambda request: httpx.Response(200, text=
        'data: {"choices":[{"delta":{"content":"Accepted"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'))
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: real_client(transport=transport, **kw))
    timing = RequestTiming()
    token = _current.set(timing)
    try:
        candidate = Session(profile=CreativeProfile(role="producer"))
        candidate.messages = [{"role": "user", "content": "synthetic request"}]
        provider = MLXProvider(Settings())
        assert "".join([chunk async for chunk in provider.stream(candidate, "synthetic request")]) == "Accepted"
        values = timing.snapshot()
        assert values["api_provider_prompt_build_count"] == 1
        assert values["api_entry_to_provider_submit_ms"] <= values["api_entry_to_provider_headers_ms"]
        assert values["api_entry_to_provider_headers_ms"] <= values["api_entry_to_provider_content_ms"]
        assert provider.metrics["provider_headers_ms"] <= provider.metrics["provider_first_content_ms"]
    finally:
        _current.reset(token)

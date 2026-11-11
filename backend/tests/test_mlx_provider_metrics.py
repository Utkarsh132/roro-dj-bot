import asyncio
import json

import httpx
import pytest

from app.config import Settings
from app.schemas import CreativeProfile
from app.services.chat import MLXProvider, build_messages
from app.services.memory import Session


def session():
    result = Session(profile=CreativeProfile(role="producer"))
    result.messages = [{"role": "user", "content": "A private synthetic question."}]
    return result


def body(usage=None, complete=True):
    event = {"choices": [{"delta": {"content": "Accepted text"}, "finish_reason": "stop" if complete else None}]}
    if usage is not None:
        event["usage"] = usage
    return "data: " + json.dumps(event) + "\n\n" + ("data: [DONE]\n\n" if complete else "")


@pytest.mark.asyncio
async def test_numeric_latency_metrics_and_request_settings_are_unchanged(monkeypatch):
    real_client = httpx.AsyncClient
    requests = []

    def response(request):
        requests.append(json.loads(request.content))
        return httpx.Response(200, text=body({"prompt_tokens": 50, "completion_tokens": 3,
                                            "prompt_tokens_details": {"cached_tokens": 20}}))

    transport = httpx.MockTransport(response)
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: real_client(transport=transport, **kwargs))
    provider = MLXProvider(Settings())
    candidate = session()
    assert "".join([part async for part in provider.stream(candidate, "question")]) == "Accepted text"
    assert requests[0] == {"model": "default_model", "messages": build_messages(candidate), "stream": True,
                           "temperature": 0.3, "max_tokens": 500, "stream_options": {"include_usage": True}}
    metrics = provider.metrics
    assert metrics["prompt_chars"] == sum(len(message["content"]) for message in requests[0]["messages"])
    assert metrics["prompt_messages"] == len(requests[0]["messages"])
    assert metrics["provider_output_chars"] == len("Accepted text")
    assert metrics["prompt_eval_count"] == 50 and metrics["eval_count"] == 3 and metrics["cached_prompt_tokens"] == 20
    assert 0 <= metrics["provider_first_content_ms"] <= metrics["provider_stream_ms"]
    assert metrics["provider_content_to_end_ms"] >= 0
    assert metrics["provider_completion_tokens_per_second"] >= 0
    assert all(isinstance(value, (int, float)) for value in metrics.values())
    assert "private" not in str(metrics)


@pytest.mark.asyncio
async def test_per_attempt_metrics_reset_when_correction_has_no_usage(monkeypatch):
    real_client = httpx.AsyncClient
    replies = [body({"prompt_tokens": 4, "completion_tokens": 2}), body()]
    transport = httpx.MockTransport(lambda request: httpx.Response(200, text=replies.pop(0)))
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: real_client(transport=transport, **kwargs))
    provider = MLXProvider(Settings())
    _ = [part async for part in provider.stream(session(), "question")]
    assert provider.metrics["eval_count"] == 2
    _ = [part async for part in provider.stream(session(), "correction")]
    assert "eval_count" not in provider.metrics
    assert "provider_completion_tokens_per_second" not in provider.metrics


@pytest.mark.asyncio
async def test_incomplete_stream_remains_rejected_with_diagnostics(monkeypatch):
    real_client = httpx.AsyncClient
    transport = httpx.MockTransport(lambda request: httpx.Response(200, text=body(complete=False)))
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: real_client(transport=transport, **kwargs))
    provider = MLXProvider(Settings())
    with pytest.raises(RuntimeError, match="completion event"):
        _ = [part async for part in provider.stream(session(), "question")]
    assert provider.metrics["provider_output_chars"] == len("Accepted text")
    assert provider.metrics["provider_stream_ms"] >= 0


@pytest.mark.asyncio
async def test_bad_usage_does_not_publish_non_numeric_metrics(monkeypatch):
    real_client = httpx.AsyncClient
    transport = httpx.MockTransport(lambda request: httpx.Response(200, text=body(
        {"prompt_tokens": "private string", "completion_tokens": -1, "prompt_tokens_details": []})))
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: real_client(transport=transport, **kwargs))
    provider = MLXProvider(Settings())
    _ = [part async for part in provider.stream(session(), "question")]
    assert "prompt_eval_count" not in provider.metrics
    assert "eval_count" not in provider.metrics
    assert all(isinstance(value, (int, float)) for value in provider.metrics.values())

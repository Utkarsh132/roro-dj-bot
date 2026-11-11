import asyncio
from contextlib import aclosing
import json
from uuid import uuid4

import httpx
import pytest
from pydantic import ValidationError

from app.config import Settings
from app.schemas import CreativeProfile
from app.services.memory import Session
from app.services.chat import MLXProvider
from app.services.generation_lifecycle import drained_provider_text
from app.services.exceptions import ProviderTerminatedError

KEY = "synthetic-model-control-key-" + "x" * 32
EPOCH = "e" * 32


def session():
    value = Session(profile=CreativeProfile(role="general"))
    value.messages = [{"role": "user", "content": "Explain groove briefly."}]
    return value


def completion():
    return 'data: ' + json.dumps({"choices": [{"delta": {"content": "Practice steadily."}, "finish_reason": "stop"}]}) + '\n\ndata: [DONE]\n\n'


@pytest.mark.asyncio
async def test_acknowledged_completion_preserves_generation_settings(monkeypatch):
    actual = httpx.AsyncClient
    generation_id = None
    requests, checks = [], 0
    def handle(request):
        nonlocal generation_id, checks
        assert request.headers["X-Roro-Model-Control"] == KEY
        if request.url.path == "/roro/capabilities":
            return httpx.Response(200, json={"protocol": "roro-generation-control-v1", "epoch": EPOCH, "engine_ready": True})
        if request.url.path == "/v1/chat/completions":
            generation_id = request.headers["X-Roro-Generation-ID"]
            requests.append(json.loads(request.content))
            return httpx.Response(200, text=completion())
        checks += 1
        return httpx.Response(200, json={"generation_id": generation_id, "epoch": EPOCH,
            "completion_confirmed": checks > 1, "state": "completed" if checks > 1 else "running"})
    transport = httpx.MockTransport(handle)
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: actual(transport=transport, **kwargs))
    provider = MLXProvider(Settings(mlx_control_key=KEY))
    assert "".join([chunk async for chunk in provider.stream(session(), "Explain groove briefly.")]) == "Practice steadily."
    assert checks == 2 and len(requests) == 1
    assert requests[0]["temperature"] == .3 and requests[0]["max_tokens"] == 500
    assert requests[0]["model"] == "default_model"
    assert KEY not in json.dumps(provider.metrics)


@pytest.mark.asyncio
@pytest.mark.parametrize('terminal_state', ['stopped', 'failed'])
async def test_terminal_ownership_ack_is_not_successful_answer_completion(monkeypatch, terminal_state):
    actual = httpx.AsyncClient
    generation_id = None
    def handle(request):
        nonlocal generation_id
        if request.url.path == '/roro/capabilities':
            return httpx.Response(200, json={'protocol': 'roro-generation-control-v1',
                'epoch': EPOCH, 'engine_ready': True})
        if request.url.path == '/v1/chat/completions':
            generation_id = request.headers['X-Roro-Generation-ID']
            return httpx.Response(200, text=completion())
        return httpx.Response(200, json={'generation_id': generation_id, 'epoch': EPOCH,
            'completion_confirmed': True, 'state': terminal_state})
    transport = httpx.MockTransport(handle)
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: actual(transport=transport, **kwargs))
    provider = MLXProvider(Settings(mlx_control_key=KEY))
    with pytest.raises(ProviderTerminatedError, match='without a complete answer'):
        _ = [text async for text in drained_provider_text(provider, session(), 'Explain groove.')]
    assert provider.metrics['provider_control_confirmed'] == 1
    assert provider.metrics['provider_control_' + terminal_state] == 1
    assert provider.metrics['provider_control_completed'] == 0
    assert provider.metrics['provider_terminal_confirmed'] == 0
    assert all(isinstance(value, (int, float)) for value in provider.metrics.values())


@pytest.mark.asyncio
@pytest.mark.parametrize('terminal_state', ['stopped', 'failed', 'completed'])
async def test_cancellation_can_release_any_verified_terminal_owner(monkeypatch, terminal_state):
    actual = httpx.AsyncClient
    provider = MLXProvider(Settings(mlx_control_key=KEY))
    provider._submission_started = True
    provider._control_id, provider._control_epoch = str(uuid4()), EPOCH
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json={
        'generation_id': provider._control_id, 'epoch': EPOCH,
        'completion_confirmed': True, 'state': terminal_state}))
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: actual(transport=transport, **kwargs))
    assert await provider.cancel_generation() is True
    assert provider._control_terminal_state == terminal_state


@pytest.mark.asyncio
async def test_cancel_before_capabilities_finish_never_submits_model_work(monkeypatch):
    actual = httpx.AsyncClient
    started, finish = asyncio.Event(), asyncio.Event()
    submitted = []
    async def handle(request):
        if request.url.path == "/roro/capabilities":
            started.set()
            await finish.wait()
            return httpx.Response(200, json={"protocol": "roro-generation-control-v1", "epoch": EPOCH, "engine_ready": True})
        submitted.append(request.url.path)
        return httpx.Response(500)
    transport = httpx.MockTransport(handle)
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: actual(transport=transport, **kwargs))
    provider = MLXProvider(Settings(mlx_control_key=KEY))
    async def consume():
        async with aclosing(drained_provider_text(provider, session(), "Explain groove.")) as output:
            return [chunk async for chunk in output]
    task = asyncio.create_task(consume())
    await started.wait()
    task.cancel()
    for _ in range(4): await asyncio.sleep(0)
    assert not task.done() and not submitted
    finish.set()
    with pytest.raises(asyncio.CancelledError): await task
    assert not submitted


@pytest.mark.asyncio
async def test_fast_cancel_waits_for_engine_ack_and_original_stream_end(monkeypatch):
    actual = httpx.AsyncClient
    requested, synchronize, ended = asyncio.Event(), asyncio.Event(), asyncio.Event()
    generation_id = None
    class Stream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"choices":[{"delta":{"content":"old draft"},"finish_reason":null}]}\n\n'
            await synchronize.wait()
            ended.set()
            yield b'data: [DONE]\n\n'
    async def handle(request):
        nonlocal generation_id
        if request.url.path == "/roro/capabilities":
            return httpx.Response(200, json={"protocol": "roro-generation-control-v1", "epoch": EPOCH, "engine_ready": True})
        if request.url.path == "/v1/chat/completions":
            generation_id = request.headers["X-Roro-Generation-ID"]
            return httpx.Response(200, stream=Stream())
        if request.url.path.startswith('/roro/cancel/'):
            requested.set()
        return httpx.Response(200, json={"generation_id": generation_id, "epoch": EPOCH,
            "completion_confirmed": synchronize.is_set(), "state": "stopped" if synchronize.is_set() else "stopping"})
    transport = httpx.MockTransport(handle)
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: actual(transport=transport, **kwargs))
    provider = MLXProvider(Settings(mlx_control_key=KEY))
    output = drained_provider_text(provider, session(), "Explain groove.")
    assert await anext(output) == "old draft"
    closing = asyncio.create_task(output.aclose())
    await requested.wait()
    assert not closing.done() and not ended.is_set()
    synchronize.set()
    await asyncio.wait_for(closing, 1)
    assert ended.is_set()


@pytest.mark.asyncio
async def test_wrong_boot_epoch_never_authorizes_replacement(monkeypatch):
    actual = httpx.AsyncClient
    provider = MLXProvider(Settings(mlx_control_key=KEY))
    provider._submission_started = True
    provider._control_id, provider._control_epoch = str(uuid4()), EPOCH
    transport = httpx.MockTransport(lambda _: httpx.Response(200, json={"generation_id": provider._control_id,
        "epoch": "f" * 32, "completion_confirmed": True, "state": "stopped"}))
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: actual(transport=transport, **kwargs))
    assert not await provider.cancel_generation()


@pytest.mark.asyncio
@pytest.mark.parametrize("ready", [None, False, "true", 1])
async def test_protocol_availability_does_not_claim_loaded_engine(monkeypatch, ready):
    actual = httpx.AsyncClient
    submitted = []
    def handle(request):
        if request.url.path == "/roro/capabilities":
            return httpx.Response(200, json={"protocol": "roro-generation-control-v1",
                "epoch": EPOCH, "engine_ready": ready})
        submitted.append(request.url.path)
        return httpx.Response(500)
    transport = httpx.MockTransport(handle)
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kwargs: actual(transport=transport, **kwargs))
    provider = MLXProvider(Settings(mlx_control_key=KEY))
    with pytest.raises(RuntimeError, match="protocol is unavailable"):
        await anext(provider.stream(session(), "Explain groove briefly."))
    assert not submitted
    assert provider._control_id is None
    assert not provider._submission_started


@pytest.mark.parametrize("origin", ["https://external.invalid", "http://192.0.2.1:8080", "http://localhost:8080/extra"])
def test_control_key_cannot_be_forwarded_to_remote_or_unexpected_origin(origin):
    with pytest.raises(ValidationError): Settings(mlx_url=origin, mlx_control_key=KEY)

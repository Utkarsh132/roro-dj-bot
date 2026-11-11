import asyncio
from contextlib import asynccontextmanager
import json

import httpx
import pytest

from app.config import Settings
from app.schemas import CreativeProfile
from app.services.chat import MLXProvider, build_messages
from app.services.generation_lifecycle import ProviderDrainError, drained_provider_text
from app.services.memory import Session
from app.services.service_http import ServiceHttpClients

KEY = 'synthetic-model-key-' + 'x' * 32
EPOCH = 'e' * 32


def session():
    value = Session(profile=CreativeProfile(role='general'))
    value.messages = [{'role': 'user', 'content': 'Explain groove briefly.'}]
    return value


def owned_clients(handle):
    transport = httpx.MockTransport(handle)
    return ServiceHttpClients(
        async_client_factory=lambda **kw: httpx.AsyncClient(transport=transport, **kw),
        sync_client_factory=lambda **kw: httpx.Client(transport=httpx.MockTransport(
            lambda _: httpx.Response(500)), **kw))


@pytest.mark.asyncio
async def test_reused_transports_keep_fresh_ownership_and_identical_generation_payloads():
    submitted, control_calls = [], []
    generation_id = None
    def handle(request):
        nonlocal generation_id
        assert request.headers['x-roro-model-control'] == KEY
        assert 'cookie' not in request.headers
        control_calls.append(request.url.path)
        if request.url.path == '/roro/capabilities':
            return httpx.Response(200, json={'protocol': 'roro-generation-control-v1', 'epoch': EPOCH, 'engine_ready': True})
        if request.url.path == '/v1/chat/completions':
            generation_id = request.headers['x-roro-generation-id']
            submitted.append((generation_id, json.loads(request.content)))
            return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"Practice steadily."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
                                  headers={'set-cookie': 'private=synthetic; Path=/'})
        return httpx.Response(200, json={'generation_id': generation_id, 'epoch': EPOCH,
                                         'state': 'completed', 'completion_confirmed': True})
    async with owned_clients(handle) as clients:
        transports = list(clients._clients.values())
        for _ in range(2):
            provider = MLXProvider(Settings(mlx_control_key=KEY), client_scope=clients.mlx)
            value = session()
            assert ''.join([text async for text in provider.stream(value, 'Explain groove briefly.')]) == 'Practice steadily.'
            assert submitted[-1][1] == {'model': 'default_model', 'messages': build_messages(value), 'stream': True,
                                       'temperature': .3, 'max_tokens': 500, 'stream_options': {'include_usage': True}}
            assert all(not client.is_closed for client in transports)
        assert submitted[0][0] != submitted[1][0]
        assert control_calls.count('/roro/capabilities') == 2
        assert len(control_calls) == 6
    assert all(client.is_closed for client in transports)


@pytest.mark.asyncio
async def test_pooled_stop_uses_independent_control_and_waits_for_ack_and_stream_end():
    requested, synchronized, ended = asyncio.Event(), asyncio.Event(), asyncio.Event()
    generation_id = None
    class Stream(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b'data: {"choices":[{"delta":{"content":"old draft"},"finish_reason":null}]}\n\n'
            await synchronized.wait()
            ended.set()
            yield b'data: [DONE]\n\n'
    async def handle(request):
        nonlocal generation_id
        if request.url.path == '/roro/capabilities':
            return httpx.Response(200, json={'protocol': 'roro-generation-control-v1', 'epoch': EPOCH, 'engine_ready': True})
        if request.url.path == '/v1/chat/completions':
            generation_id = request.headers['x-roro-generation-id']
            return httpx.Response(200, stream=Stream())
        if request.url.path.startswith('/roro/cancel/'):
            requested.set()
        return httpx.Response(200, json={'generation_id': generation_id, 'epoch': EPOCH,
            'completion_confirmed': synchronized.is_set(), 'state': 'stopped' if synchronized.is_set() else 'stopping'})
    async with owned_clients(handle) as clients:
        assert clients._clients['generation'] is not clients._clients['terminal']
        provider = MLXProvider(Settings(mlx_control_key=KEY), client_scope=clients.mlx)
        output = drained_provider_text(provider, session(), 'Explain groove.')
        assert await anext(output) == 'old draft'
        closing = asyncio.create_task(output.aclose())
        await asyncio.wait_for(requested.wait(), 1)
        assert not closing.done() and not ended.is_set()
        assert all(not client.is_closed for client in clients._clients.values())
        synchronized.set()
        await asyncio.wait_for(closing, 1)
        assert ended.is_set()
        assert all(not client.is_closed for client in clients._clients.values())


@pytest.mark.asyncio
@pytest.mark.parametrize('failure', ['unready', 'old_epoch', 'silent_eof', 'redirect'])
async def test_pooled_transport_retains_native_failure_checks(failure):
    submitted = []
    def handle(request):
        if request.url.path == '/roro/capabilities':
            return httpx.Response(200, json={'protocol': 'roro-generation-control-v1', 'epoch': EPOCH,
                                             'engine_ready': failure != 'unready'})
        if request.url.path == '/v1/chat/completions':
            submitted.append(request.headers['x-roro-generation-id'])
            if failure == 'redirect':
                return httpx.Response(302, headers={'location': 'https://external.invalid/'})
            terminal = '' if failure == 'silent_eof' else 'data: [DONE]\n\n'
            return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"text"},"finish_reason":null}]}\n\n' + terminal)
        return httpx.Response(200, json={'generation_id': submitted[-1], 'epoch': 'f'*32 if failure == 'old_epoch' else EPOCH,
                                         'state': 'completed', 'completion_confirmed': True})
    async with owned_clients(handle) as clients:
        provider = MLXProvider(Settings(mlx_control_key=KEY), client_scope=clients.mlx)
        with pytest.raises((RuntimeError, httpx.HTTPStatusError, ProviderDrainError)):
            _ = [text async for text in provider.stream(session(), 'Explain groove.')]
        if failure == 'unready':
            assert not submitted
        assert all(not client.is_closed for client in clients._clients.values())


def test_scope_binding_is_allowed_only_before_owned_generation():
    provider = MLXProvider(Settings())
    scope = object()
    provider.bind_client_scope(scope)
    assert provider._client_scope is scope
    provider._submission_started = True
    with pytest.raises(RuntimeError, match='before generation'):
        provider.bind_client_scope(object())


@pytest.mark.asyncio
async def test_scope_cannot_change_after_capabilities_transport_starts():
    @asynccontextmanager
    async def scope(purpose):
        yield object()
    provider = MLXProvider(Settings(), client_scope=scope)
    async with provider._client('capabilities', 5):
        with pytest.raises(RuntimeError, match='before generation'):
            provider.bind_client_scope(scope)

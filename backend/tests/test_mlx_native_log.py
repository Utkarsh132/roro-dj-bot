"""Content-free native correlation, not proof from a preparation label alone."""
from contextlib import asynccontextmanager
import json
import logging
from uuid import UUID

import httpx
import pytest

from app.config import Settings
from app.schemas import CreativeProfile
from app.services.chat import MLXProvider, logger
from app.services.logging_config import JsonFormatter
from app.services.memory import Session
from app.services.request_timing import RequestTiming, _current

KEY = 'synthetic-native-log-control-key-at-least-32-characters'
EPOCH = 'abcd1234' * 4
PRIVATE_PROMPT = 'Private synthetic user material must never enter the logs.'
PRIVATE_REPLY = 'Private synthetic answer words.'


def task_session():
    value = Session(profile=CreativeProfile(role='general'))
    value.messages = [{'role': 'user', 'content': PRIVATE_PROMPT}]
    return value


@pytest.fixture
def records():
    captured = []
    class Handler(logging.Handler):
        def emit(self, record):
            if record.getMessage().startswith('provider.native_'):
                captured.append(record)
    handler = Handler()
    logger.addHandler(handler)
    try:
        yield captured
    finally:
        logger.removeHandler(handler)


def provider_with_transport(handler):
    @asynccontextmanager
    async def scope(_):
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            yield client
    return MLXProvider(Settings(_env_file=None, model_provider='mlx', mlx_url='http://127.0.0.1:9',
        mlx_control_key=KEY), client_scope=scope)


@pytest.mark.asyncio
async def test_native_ids_and_first_raw_content_are_correlated_once_without_private_content(records):
    requests, identifier = [], [None]
    def handle(request):
        requests.append(request)
        if request.url.path == '/roro/capabilities':
            return httpx.Response(200, json={'protocol': 'roro-generation-control-v1', 'epoch': EPOCH, 'engine_ready': True})
        if request.url.path == '/v1/chat/completions':
            identifier[0] = request.headers['X-Roro-Generation-ID']
            events = [
                {'choices': [{'delta': {'content': ''}, 'finish_reason': None}]},
                {'choices': [{'delta': {'content': 'Private synthetic '}, 'finish_reason': None}]},
                {'choices': [{'delta': {'content': 'answer words.'}, 'finish_reason': 'stop'}]},
            ]
            return httpx.Response(200, text=''.join('data: ' + json.dumps(event) + '\n\n' for event in events) + 'data: [DONE]\n\n')
        return httpx.Response(200, json={'generation_id': identifier[0], 'epoch': EPOCH,
            'state': 'completed', 'completion_confirmed': True})
    provider = provider_with_transport(handle)
    timing = RequestTiming()
    token = _current.set(timing)
    try:
        result = ''.join([value async for value in provider.stream(task_session(), PRIVATE_PROMPT)])
    finally:
        _current.reset(token)
    assert result == PRIVATE_REPLY
    assert [record.getMessage() for record in records] == ['provider.native_prepared', 'provider.native_first_content']
    assert str(UUID(identifier[0])) == identifier[0]
    encoded = [json.loads(JsonFormatter().format(record)) for record in records]
    for value in encoded:
        assert value['request_id'] == timing.request_id
        assert value['native_generation_id'] == identifier[0] and value['native_epoch'] == EPOCH
        assert value['provider'] == 'mlx' and value['timestamp']
    assert encoded[1]['duration_ms'] >= 0
    assert encoded[1]['performance'] == {'first_chunk_chars': len('Private synthetic ')}
    serialized = json.dumps(encoded)
    assert KEY not in serialized and PRIVATE_PROMPT not in serialized and PRIVATE_REPLY not in serialized
    assert 'Private synthetic ' not in serialized
    assert identifier[0] not in json.dumps(provider.metrics) and EPOCH not in json.dumps(provider.metrics)
    submitted = [request for request in requests if request.url.path == '/v1/chat/completions']
    assert len(submitted) == 1
    body = json.loads(submitted[0].content)
    assert body['temperature'] == .3 and body['max_tokens'] == 500
    assert PRIVATE_PROMPT in body['messages'][-1]['content']


@pytest.mark.asyncio
async def test_prepared_control_without_submission_has_no_content_event(records):
    requests = []
    def handle(request):
        requests.append(request.url.path)
        return httpx.Response(200, json={'protocol': 'roro-generation-control-v1', 'epoch': EPOCH, 'engine_ready': True})
    provider = provider_with_transport(handle)
    assert await provider.cancel_generation()
    assert [value async for value in provider.stream(task_session(), PRIVATE_PROMPT)] == []
    assert requests == ['/roro/capabilities']
    assert [record.getMessage() for record in records] == ['provider.native_prepared']


@pytest.mark.asyncio
@pytest.mark.parametrize('epoch', ['private-text-' + 'x' * 19, 'z' * 32, 'a' * 31, None, 123])
async def test_invalid_native_epoch_is_not_logged_or_submitted(records, epoch):
    requests = []
    def handle(request):
        requests.append(request.url.path)
        return httpx.Response(200, json={'protocol': 'roro-generation-control-v1', 'epoch': epoch, 'engine_ready': True})
    provider = provider_with_transport(handle)
    with pytest.raises(RuntimeError, match='cancellation protocol is unavailable'):
        _ = [value async for value in provider.stream(task_session(), PRIVATE_PROMPT)]
    assert not records and requests == ['/roro/capabilities']


@pytest.mark.asyncio
async def test_log_failure_cannot_change_native_completion(monkeypatch):
    identifier = [None]
    def handle(request):
        if request.url.path == '/roro/capabilities':
            return httpx.Response(200, json={'protocol': 'roro-generation-control-v1', 'epoch': EPOCH, 'engine_ready': True})
        if request.url.path == '/v1/chat/completions':
            identifier[0] = request.headers['X-Roro-Generation-ID']
            return httpx.Response(200, text='data: ' + json.dumps({'choices': [{'delta': {'content': PRIVATE_REPLY}, 'finish_reason': 'stop'}]}) + '\n\ndata: [DONE]\n\n')
        return httpx.Response(200, json={'generation_id': identifier[0], 'epoch': EPOCH,
            'state': 'completed', 'completion_confirmed': True})
    monkeypatch.setattr(logger, 'info', lambda *_args, **_kwargs: (_ for _ in ()).throw(RuntimeError('Synthetic log failure')))
    provider = provider_with_transport(handle)
    assert ''.join([value async for value in provider.stream(task_session(), PRIVATE_PROMPT)]) == PRIVATE_REPLY
    assert provider.metrics['provider_control_completed'] == provider.metrics['provider_terminal_confirmed'] == 1

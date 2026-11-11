import json

import httpx
import pytest

from app.config import Settings
from app.schemas import CreativeProfile
from app.services.chat import MLXProvider, OllamaProvider, build_messages
from app.services.memory import Session
from app.services.response_contract import contract_for_request


def stub_transport(monkeypatch, body):
    actual_client = httpx.AsyncClient
    transport = httpx.MockTransport(lambda request: httpx.Response(200, text=body))
    monkeypatch.setattr(httpx, 'AsyncClient', lambda **kwargs: actual_client(transport=transport, **kwargs))


def make_session():
    session = Session(profile=CreativeProfile(role='producer'))
    session.messages = [{'role': 'user', 'content': 'Explain release recovery.'}]
    return session


@pytest.mark.asyncio
@pytest.mark.parametrize('provider_type', [MLXProvider, OllamaProvider])
async def test_provider_silent_eof_is_not_a_successful_turn(monkeypatch, provider_type):
    if provider_type is MLXProvider:
        body = 'data: ' + json.dumps({'choices': [{'delta': {'content': 'Partial'}, 'finish_reason': None}]}) + '\n\n'
    else:
        body = json.dumps({'message': {'content': 'Partial'}, 'done': False}) + '\n'
    stub_transport(monkeypatch, body)
    provider = provider_type(Settings())
    with pytest.raises(RuntimeError, match='completion event'):
        _ = [piece async for piece in provider.stream(make_session(), 'Explain release recovery.')]


@pytest.mark.asyncio
@pytest.mark.parametrize('terminal', ['done_marker', 'finish_reason'])
async def test_mlx_accepts_either_documented_completion_signal(monkeypatch, terminal):
    event = {'choices': [{'delta': {'content': 'Complete'}, 'finish_reason': 'stop' if terminal == 'finish_reason' else None}]}
    body = 'data: ' + json.dumps(event) + '\n\n'
    if terminal == 'done_marker':
        body += 'data: [DONE]\n\n'
    stub_transport(monkeypatch, body)
    reply = ''.join([piece async for piece in MLXProvider(Settings()).stream(make_session(), 'Explain release recovery.')])
    assert reply == 'Complete'


@pytest.mark.asyncio
async def test_ollama_accepts_done_true(monkeypatch):
    body = json.dumps({'message': {'content': 'Complete'}, 'done': True, 'done_reason': 'stop'}) + '\n'
    stub_transport(monkeypatch, body)
    reply = ''.join([piece async for piece in OllamaProvider(Settings()).stream(make_session(), 'Explain release recovery.')])
    assert reply == 'Complete'


def test_response_contract_and_current_date_are_dynamic_not_system_rules():
    session = make_session()
    session.response_contract_block = contract_for_request('No lyrics. Explain release recovery.').context()
    messages = build_messages(session)
    assert 'Response contract for this turn' not in messages[0]['content']
    assert 'Current UTC date:' not in messages[0]['content']
    assert 'Response contract for this turn' in messages[-1]['content']
    assert 'Current UTC date:' in messages[-1]['content']

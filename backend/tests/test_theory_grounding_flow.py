"""Grounding/lifecycle tests with controlled prose, not music-quality scores."""
import asyncio
import copy
import json
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import app, get_orchestrator
from app.schemas import ChatRequest
from app.services.chat import build_messages
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.exceptions import ProviderError, ResponseConstraintError, SessionConflictError
from test_persistence_refactor import repository

TASK = 'Spell Bb minor and F# major triads, calculate 32 bars of 4/4 at 120 quarter-note BPM, and explain a practical transition. Under 180 words.'
GOOD = 'As a suggestion, keep the first section sparse and introduce one percussion layer near its end. Audition the transition before committing. [KB2]'
BAD = 'Those 32 bars last 16 seconds. [KB1]'


class Provider:
    name = 'controlled'

    def __init__(self, replies):
        self.replies = iter(replies)
        self.sessions = []
        self.metrics = {}

    async def complete(self, session, message):
        self.sessions.append(copy.deepcopy(session))
        value = next(self.replies)
        if isinstance(value, Exception):
            raise value
        return value


def service(repository, monkeypatch, replies):
    import app.services.chat_orchestrator as module
    provider = Provider(replies)
    monkeypatch.setattr(module, 'get_provider', lambda _: provider)
    cards = [{'title': str(i), 'kind': 'knowledge', 'marker': f'[KB{i}]'} for i in (1, 2)]
    monkeypatch.setattr(module, 'knowledge_block', AsyncMock(return_value=('Reference text', cards)))
    save = Mock(wraps=repository.save_turn)
    monkeypatch.setattr(repository, 'save_turn', save)
    return ChatOrchestrator(Settings(model_provider='fallback'), repository), provider, save


@pytest.mark.parametrize('streaming', [False, True])
@pytest.mark.parametrize('replies,status,retries', [([GOOD], 'accepted', 0), ([BAD, GOOD], 'corrected', 1), ([BAD, BAD], 'fallback', 1)])
def test_http_grounding_atomic_restore(repository, monkeypatch, streaming, replies, status, retries, authenticate_http_repository):
    authenticate_http_repository(repository)
    runner, provider, save = service(repository, monkeypatch, replies)
    app.dependency_overrides[get_orchestrator] = lambda: runner
    try:
        with TestClient(app) as client:
            response = client.post('/api/v1/chat' + ('/stream' if streaming else ''), json={'session_id': 'grounding-flow', 'message': TASK, 'web': False})
        assert response.status_code == 200
        if streaming:
            events = [json.loads(line) for line in response.text.splitlines()]
            result = events[-1]['response']
            displayed = ''.join(e['text'] for e in events if e['type'] == 'delta')
            assert displayed == result['reply']
            assert BAD not in displayed
        else:
            result = response.json()
        assert result['quality']['status'] == status
        assert result['quality']['retry_count'] == retries
        assert result['quality']['buffered']
        assert '64' in result['reply'] and '16 seconds' not in result['reply']
        assert len(result['tool_evidence']) == 3
        assert len(provider.sessions) == 1 + retries
        assert save.call_count == 1
        saved = repository.get_session_with_messages('grounding-flow')['messages']
        assert [m['content'] for m in saved] == [TASK, result['reply']]
        assert saved[-1]['tool_evidence'] == result['tool_evidence']
        assert [s['marker'] for s in saved[-1]['sources']] == ([] if status == 'fallback' else ['[KB2]'])
        if retries:
            assert provider.sessions[0].messages == provider.sessions[1].messages
            assert 'Focused correction' in provider.sessions[1].response_contract_block
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize('streaming', [False, True])
def test_correction_provider_outage_separate(repository, monkeypatch, streaming, authenticate_http_repository):
    authenticate_http_repository(repository)
    runner, provider, save = service(repository, monkeypatch, [BAD, RuntimeError('offline')])
    app.dependency_overrides[get_orchestrator] = lambda: runner
    try:
        with TestClient(app) as client:
            response = client.post('/api/v1/chat' + ('/stream' if streaming else ''), json={'session_id': 'grounding-outage', 'message': TASK, 'web': False})
        if streaming:
            events = [json.loads(line) for line in response.text.splitlines()]
            assert events[-1]['message'] == 'Model provider unavailable'
            assert not any(e['type'] == 'delta' for e in events)
        else:
            assert response.status_code == 502
        assert len(provider.sessions) == 2 and save.call_count == 0
        assert repository.get_session_with_messages('grounding-outage')['messages'] == []
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
@pytest.mark.parametrize('stage', ['generating', 'correcting', 'saving'])
async def test_cancel_before_persistence(repository, monkeypatch, stage):
    runner, provider, save = service(repository, monkeypatch, [BAD, GOOD])
    stream = runner.stream_chat(ChatRequest(session_id='grounding-stop', message=TASK, web=False))
    seen = []
    async for event in stream:
        seen.append(event)
        if event.get('stage') == stage:
            break
    await stream.aclose()
    assert not any(event['type'] == 'delta' for event in seen)
    assert save.call_count == 0
    assert repository.get_session_with_messages('grounding-stop')['messages'] == []


@pytest.mark.asyncio
async def test_truncated_or_silent_stream_never_accepted(repository, monkeypatch):
    runner, provider, save = service(repository, monkeypatch, [GOOD])
    async def truncated(session, message):
        provider.metrics = {'output_truncated': True}
        yield GOOD
    provider.stream = truncated
    with pytest.raises(ResponseConstraintError):
        await runner.handle_chat(ChatRequest(session_id='grounding-cut', message=TASK, web=False))
    assert save.call_count == 0
    assert repository.get_session_with_messages('grounding-cut')['messages'] == []


@pytest.mark.asyncio
async def test_conflict_does_not_emit_buffered_answer(repository, monkeypatch):
    runner, provider, save = service(repository, monkeypatch, [GOOD])
    save.side_effect = SessionConflictError('changed')
    events = []
    with pytest.raises(SessionConflictError):
        async for event in runner.stream_chat(ChatRequest(session_id='grounding-conflict', message=TASK, web=False)):
            events.append(event)
    assert not any(e['type'] == 'delta' for e in events)
    assert repository.get_session_with_messages('grounding-conflict')['messages'] == []


def test_provider_history_contains_only_chat_fields():
    from app.schemas import CreativeProfile
    from app.services.memory import Session
    runtime = Session(profile=CreativeProfile(role='general'), messages=[
        {'role': 'user', 'content': 'Calculate duration', 'tool_evidence': []},
        {'role': 'assistant', 'content': 'Which BPM?', 'tool_evidence': [{'status': 'clarification_needed'}]},
        {'role': 'user', 'content': '120 BPM', 'tool_evidence': []}])
    assert all(set(message) == {'role', 'content'} for message in build_messages(runtime))


def test_evaluation_capture_is_opt_in_and_synthetic_only(tmp_path):
    from app.services.evaluation_capture import capture_candidate
    directory = tmp_path / 'synthetic-captures'
    settings = Settings(model_provider='fallback', env='evaluation', evaluation_capture_dir=str(directory))
    capture_candidate(settings, 'personal-session', 'a' * 32, 0, 'private', [], (), {})
    assert not directory.exists()
    capture_candidate(settings, 'grounding-eval-example', 'a' * 32, 0, 'synthetic', [], (), {})
    assert json.loads(next(directory.iterdir()).read_text())['candidate'] == 'synthetic'

"""Supplied controls explain filters; they do not establish audible results."""
import json
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.config import Settings
from app.main import app, get_orchestrator
from app.schemas import StudioContext
from app.services.chat import describe_studio
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.studio_router import standalone_studio_request, try_studio_state


ORIGINAL = 'In Studio my EQ low shelf is -2 dB at 120 Hz. What does that setting do?'


@pytest.mark.parametrize('kind,frequency,gain,phrase', [
    ('lowshelf', '120', -2, 'well below'),
    ('highshelf', '4000', 3, 'well above'),
    ('peaking', '120', -2, 'at its centre'),
])
def test_known_filter_effects_are_distinct(kind, frequency, gain, phrase):
    state = StudioContext(filename='synthetic.wav', eq_db={frequency: gain}, eq_filter_type=kind, eq_q=1.1)
    answer = try_studio_state(f'What does the EQ setting at {frequency} Hz do?', state)
    assert phrase in answer and '0 dB' in answer
    assert 'do not establish what the track sounds like' in answer
    assert 'downstream output trim' in answer
    assert 'Q controls bandwidth' in answer if kind == 'peaking' else 'smoothly' in answer


def test_original_failure_is_repaired_without_guessing_legacy_client_type():
    answer = try_studio_state(ORIGINAL, StudioContext(filename='synthetic.wav', eq_db={'120': -2}))
    assert 'described 120 Hz low shelf' in answer
    assert 'approaches -2 dB well below' in answer and 'not -2 dB at every frequency below' in answer
    assert 'implementation' in answer
    unknown = try_studio_state('What does my 120 Hz EQ setting do?', StudioContext(filename='synthetic.wav', eq_db={'120': -2}))
    assert 'Filter type was not supplied' in unknown


def test_browser_peaking_metadata_takes_precedence_over_shelf_label():
    state = StudioContext(filename='synthetic.wav', eq_db={'120': -2}, eq_filter_type='peaking', eq_q=1.1)
    answer = try_studio_state(ORIGINAL, state)
    assert 'differs' in answer and '120 Hz peaking (bell)' in answer and 'Q is 1.1' in answer
    assert 'approaches -2 dB well below' not in answer
    assert 'peaking (bell)' in describe_studio(state)


@pytest.mark.parametrize('message', [
    'What does my 120 Hz EQ do? Search the latest Ableton news.',
    'Read my EQ settings and explain a practical mix change.',
    'What does my 120 Hz EQ do and spell Eb minor?',
    'How should I improve my EQ?',
    'Critique this quote: "In Studio my EQ low shelf is -2 dB at 120 Hz. What does that setting do?"',
])
def test_eq_effect_does_not_swallow_other_requests_or_quoted_material(message):
    assert not standalone_studio_request(message)


@pytest.mark.parametrize('suffix', [
    'Do not search the web.', 'No web lookup is needed.',
    'Without browsing online, please.', 'Don’t use the internet.',
])
def test_lookup_prohibition_does_not_turn_supplied_controls_into_public_information(suffix):
    request = 'What is my 700 Hz EQ gain? ' + suffix
    assert standalone_studio_request(request)
    answer = try_studio_state(request, StudioContext(filename='synthetic.wav', eq_db={'700': 2}))
    assert '+2.0 dB' in answer and 'verify' not in answer.casefold()


@pytest.mark.parametrize('message', [
    'What is my 700 Hz EQ gain? Search current official sampler release notes.',
    'Do not search Acacia; what is my EQ gain and what is the latest sampler release?',
])
def test_independent_positive_public_task_still_prevents_state_only_answer(message):
    assert not standalone_studio_request(message)


@pytest.mark.parametrize('q', [0, -1, float('inf'), float('nan'), 101])
def test_invalid_supplied_q_is_rejected(q):
    with pytest.raises(ValidationError):
        StudioContext(filename='synthetic.wav', eq_q=q)


@pytest.mark.parametrize('streaming', [False, True])
def test_both_endpoints_answer_original_question_without_search_or_model(isolated_api_storage, monkeypatch, streaming):
    import app.services.chat_orchestrator as module
    search = AsyncMock(side_effect=AssertionError('Studio controls must not trigger a web lookup'))
    monkeypatch.setattr(module, 'retrieve_web', search)
    monkeypatch.setattr(module, 'web_enabled', lambda: True)
    monkeypatch.setattr(module, 'get_provider', lambda _: (_ for _ in ()).throw(AssertionError('No model needed')))
    runner = ChatOrchestrator(Settings(model_provider='fallback'), isolated_api_storage)
    app.dependency_overrides[get_orchestrator] = lambda: runner
    try:
        with TestClient(app) as client:
            response = client.post('/api/v1/chat' + ('/stream' if streaming else ''), json={
                'session_id': 'eq-beta-readiness', 'message': ORIGINAL,
                'studio': {'filename': 'synthetic.wav', 'eq_db': {'120': -2}}, 'web': True,
            })
        assert response.status_code == 200
        result = json.loads(response.text.splitlines()[-1])['response'] if streaming else response.json()
        assert result['provider'] == 'studio' and result['quality']['retry_count'] == 0
        assert 'not -2 dB at every frequency below' in result['reply']
        assert 'unverified' not in result['reply'].casefold() and result['sources'] == []
        search.assert_not_awaited()
        restored = isolated_api_storage.get_session_with_messages('eq-beta-readiness')
        assert len(restored['messages']) == 2 and restored['messages'][-1]['content'] == result['reply']
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)

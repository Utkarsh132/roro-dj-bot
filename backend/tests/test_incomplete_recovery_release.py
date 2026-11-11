"""A length finish remains a failed, unsaved turn with explicit safe recovery."""
import json

import pytest
from fastapi.testclient import TestClient

from app.main import app, get_orchestrator, get_repository
from app.schemas import ChatRequest
from app.services.exceptions import ResponseConstraintError
from test_persistence_refactor import repository
from test_response_quality import service_for


def test_incomplete_details_offer_action_without_private_material():
    details = ResponseConstraintError(['incomplete_output'], 1, 'safe-request-id').public_details()
    assert details['recovery'] == {'kind': 'compact_retry', 'requires_user_action': True,
                                   'saved': False, 'preserves_requirements': True}
    assert set(details) == {'code', 'rule_ids', 'retry_count', 'request_id', 'recovery'}
    assert 'recovery' not in ResponseConstraintError(['words'], 1).public_details()


@pytest.mark.parametrize('streaming', [False, True])
@pytest.mark.parametrize('partial,correcting', [('', False), ('An unfinished explanation', False),
                                              ('Copper Lantern Wake\nAmber River Static', True)])
def test_length_finish_never_becomes_saved_or_an_outage(repository, authenticate_http_repository,
        monkeypatch, streaming, partial, correcting):
    import app.services.chat_orchestrator as module
    authenticate_http_repository(repository)
    service, provider = service_for(repository, monkeypatch, [])
    calls = []
    class Limited:
        name = 'release-length-test'
        metrics = {}
        async def stream(self, session, message):
            calls.append(message)
            self.metrics = {'output_truncated': int(not correcting or len(calls) == 2)}
            if correcting and len(calls) == 1:
                yield 'Copper\nAmber'
            elif partial:
                yield partial
    monkeypatch.setattr(module, 'get_provider', lambda _: Limited())
    previous_repository = app.dependency_overrides[get_repository]
    app.dependency_overrides[get_repository] = lambda: repository
    app.dependency_overrides[get_orchestrator] = lambda: service
    task = ('Give exactly two original three-word track titles. Titles only.' if correcting
            else 'Explain how a filter changes a musical sound.')
    try:
        with TestClient(app) as client:
            response = client.post('/api/v1/chat/stream' if streaming else '/api/v1/chat',
                json={'session_id': 'release-incomplete', 'message': task, 'web': False})
            if streaming:
                events = [json.loads(line) for line in response.text.splitlines()]
                error = events[-1]
                assert error['type'] == 'error'
                assert not any(e['type'] == 'done' for e in events)
                if correcting:
                    assert not any(e['type'] == 'delta' for e in events)
            else:
                assert response.status_code == 422
                error = response.json()
            assert error['rule_ids'] == ['incomplete_output']
            assert error['recovery']['kind'] == 'compact_retry'
            assert error['retry_count'] == int(correcting)
            assert 'provider unavailable' not in json.dumps(error).lower()
            assert len(calls) == (2 if correcting else 1)
            history = client.get('/api/v1/sessions/release-incomplete')
            assert history.status_code == 200 and history.json()['messages'] == []
    finally:
        app.dependency_overrides.pop(get_orchestrator, None)
        app.dependency_overrides[get_repository] = previous_repository

"""Shared HTTP runner, real isolated durable DB, controlled native transport."""
from contextlib import asynccontextmanager
import hashlib
import json
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import Settings
from app.db.models import ChatMessageModel, ChatSessionModel, CopilotRequestLeaseModel as Lease, CopilotUsageDayModel as Usage
from app.main import app, get_orchestrator
from app.schemas import CreativeRole
from app.services.admission import AdmissionController
from app.services.chat import MLXProvider
from app.services.chat_orchestrator import ChatOrchestrator
from app.services.exceptions import SessionConflictError, SessionNotFoundError, AuthenticationVerificationUnavailableError

EPOCH = 'a' * 32
KEY = 'synthetic-bounded-control-' + 'x' * 32
TITLE = 'Give one original two-word title. Titles only. Exclude "heart".'


class Native:
    def __init__(self, script, *, count_fits=True, boundary_valid=True, epoch_changed=False, connect_failure=False,
                 terminal_states=None):
        self.script = script
        self.count_fits, self.boundary_valid = count_fits, boundary_valid
        self.submitted, self.counted, self.ids = [], [], []
        self.current = None
        self.epoch_changed, self.connect_failure = epoch_changed, connect_failure
        self.terminal_states = terminal_states or {}

    async def __call__(self, request):
        assert request.headers['X-Roro-Model-Control'] == KEY
        path = request.url.path
        if path == '/roro/capabilities':
            return httpx.Response(200, json={'protocol': 'roro-generation-control-v1',
                'epoch': 'b' * 32 if self.epoch_changed and self.counted else EPOCH,
                'engine_ready': True, 'token_count_protocol': 'roro-token-count-v1'})
        if path == '/roro/token-count':
            self.counted.append(request)
            return httpx.Response(200, json={'protocol': 'roro-token-count-v1', 'epoch': EPOCH,
                'payload_sha256': hashlib.sha256(request.content).hexdigest(),
                'prompt_tokens': 1900 if self.count_fits else 3597, 'fits_context': self.count_fits})
        if path == '/v1/chat/completions':
            index = len(self.submitted)
            if index and self.connect_failure:
                raise httpx.ConnectError('Synthetic native outage', request=request)
            text, reason, framed = self.script[index]
            body = json.loads(request.content)
            assert body['temperature'] == .3 and body['max_tokens'] == 500
            self.current = request.headers['X-Roro-Generation-ID']
            self.ids.append(self.current)
            self.submitted.append(body)
            if 'X-Roro-Expected-Epoch' in request.headers:
                assert request.headers['X-Roro-Expected-Epoch'] == EPOCH
                assert request.content == self.counted[-1].content
            if framed:
                boundary = body['messages'][-2]['content'][-32:]
                text = (boundary if self.boundary_valid else 'wrong frame') + text
            event = {'choices': [{'delta': {'content': text}, 'finish_reason': reason}]}
            return httpx.Response(200, text='data: ' + json.dumps(event) + '\n\ndata: [DONE]\n\n')
        assert path == '/roro/generations/' + self.current
        return httpx.Response(200, json={'generation_id': self.current, 'epoch': EPOCH,
            'completion_confirmed': True,
            'state': self.terminal_states.get(len(self.submitted) - 1, 'completed')})


@pytest.fixture
def setup_flow(isolated_api_storage, monkeypatch):
    import app.services.chat_orchestrator as module
    repository = isolated_api_storage
    def configure(script, **options):
        config = Settings(_env_file=None, model_provider='mlx', mlx_control_key=KEY,
            durable_admission_enabled=True, copilot_bounded_continuation_enabled=True,
            user_requests_per_minute=100, warm_model_on_start=False)
        controller = AdmissionController(config, session_factory=repository.session_factory)
        monkeypatch.setattr(app.state, 'admission', controller)
        native = Native(script, **options)
        @asynccontextmanager
        async def scope(purpose):
            async with httpx.AsyncClient(transport=httpx.MockTransport(native), trust_env=False) as client:
                yield client
        monkeypatch.setattr(module, 'get_provider', lambda _: MLXProvider(config, client_scope=scope))
        service = ChatOrchestrator(config, repository, drain_provider=True)
        app.dependency_overrides[get_orchestrator] = lambda: service
        return native, repository, controller
    yield configure
    app.dependency_overrides.pop(get_orchestrator, None)


def submit(client, payload, stream):
    response = client.post('/api/v1/chat/stream' if stream else '/api/v1/chat', json=payload)
    events = [json.loads(line) for line in response.text.splitlines()] if stream else []
    done = next((e['response'] for e in events if e['type'] == 'done'), None) if stream else (
        response.json() if response.status_code == 200 else None)
    return response, events, done


def accounting(repository):
    with repository.session_factory() as db:
        leases = db.scalars(select(Lease)).all()
        usage = db.scalar(select(Usage).where(Usage.scope == 'global'))
        return ([(v.state, v.attempts, v.reserved_output_tokens) for v in leases],
                (usage.requests, usage.reserved_output_tokens, usage.charged_output_tokens))


@pytest.mark.parametrize('stream', [False, True])
def test_one_tail_completes_same_turn_without_duplicate_prefix_or_history(setup_flow, stream):
    prefix, suffix = 'The room sha', 'pes the drum sound.'
    native, repository, controller = setup_flow([(prefix, 'length', False), (suffix, 'stop', True)])
    payload = dict(session_id='bounded-ordinary', message='Explain drum room reflections.', web=False,
                   client_turn_id=str(uuid4()))
    with TestClient(app) as client:
        response, events, result = submit(client, payload, stream)
        assert response.status_code == 200, response.text
        assert result['reply'] == prefix + suffix
        assert result['quality']['continuation_count'] == 1 and result['quality']['retry_count'] == 0
        assert result['performance']['initial_output_truncated'] == 1
        assert result['performance']['output_truncated'] == 0
        assert result['performance']['continuation_provider_terminal_confirmed'] == 1
        assert all(isinstance(v, (int, float)) for v in result['performance'].values())
        if stream:
            assert ''.join(e['text'] for e in events if e['type'] == 'delta') == prefix + suffix
            assert any(e.get('stage') == 'continuing' for e in events)
        snapshot = repository.get_session_with_messages(payload['session_id'])
        assert [(m['role'], m['content']) for m in snapshot['messages']] == [
            ('user', payload['message']), ('assistant', prefix + suffix)]
        before = len(native.submitted)
        replay, _, again = submit(client, payload, stream)
        assert replay.status_code == 200 and again['reply'] == result['reply']
        assert again['performance']['idempotency_replay'] == 1 and len(native.submitted) == before
    assert native.submitted[1]['messages'][:-2] == native.submitted[0]['messages']
    assert len(set(native.ids)) == 2
    assert accounting(repository) == ([('closed', 2, 0)], (1, 0, 1000))
    assert controller.capacity()['available'] == 1


@pytest.mark.parametrize('stream', [False, True])
def test_joined_candidate_receives_one_counted_correction_and_final_citations_only(setup_flow, monkeypatch, stream):
    from unittest.mock import AsyncMock
    import app.services.chat_orchestrator as module
    sources = [{'title': 'Synthetic card one', 'marker': '[KB1]'},
               {'title': 'Synthetic card two', 'marker': '[KB2]'}]
    monkeypatch.setattr(module, 'knowledge_block', AsyncMock(return_value=('Synthetic evidence.', sources)))
    native, repository, _ = setup_flow([('Broken Hea', 'length', False),
        ('rt [KB1]', 'stop', True), ('Silver Lantern [KB2]', 'stop', False)])
    payload = dict(session_id='bounded-corrected', message=TITLE, web=False, client_turn_id=str(uuid4()))
    with TestClient(app) as client:
        response, events, result = submit(client, payload, stream)
    assert response.status_code == 200, response.text
    assert result['reply'] == 'Silver Lantern [KB2]'
    assert result['quality']['retry_count'] == result['quality']['continuation_count'] == 1
    assert [s['marker'] for s in result['sources']] == ['[KB2]']
    if stream:
        assert ''.join(e['text'] for e in events if e['type'] == 'delta') == result['reply']
        assert 'Broken Heart' not in response.text
    snapshot = repository.get_session_with_messages(payload['session_id'])
    assert [m['content'] for m in snapshot['messages']] == [TITLE, result['reply']]
    assert [s['marker'] for s in snapshot['messages'][-1]['sources']] == ['[KB2]']
    assert 'Broken Heart [KB1]' in native.submitted[-1]['messages'][-1]['content']
    original = native.submitted[0]['messages']
    corrected = native.submitted[-1]['messages']
    assert original[-1]['content'].endswith('\n\nUser request:\n' + TITLE)
    assert corrected[:-1] == original[:-1]
    assert corrected[-1]['content'].startswith(original[-1]['content'] + '\n\n')
    assert corrected[-1]['content'].endswith('not a copy of the rejected claim.')
    assert accounting(repository) == ([('closed', 3, 0)], (1, 0, 1500))


@pytest.mark.parametrize('stream', [False, True])
@pytest.mark.parametrize('failure', ['tail_length', 'wrong_frame', 'count_refused', 'repeated_violation'])
def test_incomplete_or_rejected_tail_never_saves_and_never_repeats_automatically(setup_flow, stream, failure):
    script = [('Broken Hea', 'length', False), ('rt', 'length' if failure == 'tail_length' else 'stop', True)]
    if failure == 'repeated_violation':
        script.append(('Frozen Heart', 'stop', False))
    native, repository, controller = setup_flow(script, count_fits=failure != 'count_refused',
                                               boundary_valid=failure != 'wrong_frame')
    payload = dict(session_id='bounded-refused', message=TITLE, web=False, client_turn_id=str(uuid4()))
    with TestClient(app) as client:
        response, events, result = submit(client, payload, stream)
    assert result is None
    if stream:
        assert response.status_code == 200 and events[-1]['type'] == 'error'
        assert events[-1]['code'] == 'response_constraint_failed'
        assert not any(e['type'] in {'delta', 'done'} for e in events)
    else:
        assert response.status_code == 422 and response.json()['code'] == 'response_constraint_failed'
    assert repository.get_session_with_messages(payload['session_id'])['messages'] == []
    expected = 1 if failure == 'count_refused' else 3 if failure == 'repeated_violation' else 2
    assert len(native.submitted) == expected
    assert accounting(repository) == ([('closed', expected, 0)], (1, 0, expected * 500))
    assert controller.capacity()['available'] == 1


def test_revision_authorization_never_recreates_a_deleted_owned_session(isolated_api_storage):
    repository = isolated_api_storage
    repository.load_runtime('deleted-before-tail', CreativeRole.GENERAL)
    repository.authorize_session('deleted-before-tail', expected_version=0)
    repository.delete_session('deleted-before-tail')
    with pytest.raises(SessionNotFoundError):
        repository.authorize_session('deleted-before-tail', allow_new=True, expected_version=0)
    with repository.session_factory() as db:
        assert db.get(ChatSessionModel, 'deleted-before-tail') is None


def test_revision_authorization_rejects_changed_version_without_modifying_messages(isolated_api_storage):
    repository = isolated_api_storage
    runtime, version = repository.load_runtime('changed-before-tail', CreativeRole.GENERAL)
    repository.save_turn('changed-before-tail', runtime, 'Original synthetic task.', 'Accepted synthetic answer.', version)
    with pytest.raises(SessionConflictError):
        repository.authorize_session('changed-before-tail', expected_version=version)
    repository.authorize_session('changed-before-tail', expected_version=version + 1)
    assert len(repository.get_session_with_messages('changed-before-tail')['messages']) == 2


@pytest.mark.parametrize('stream', [False, True])
def test_length_finished_correction_does_not_obtain_a_continuation(setup_flow, stream):
    native, repository, _ = setup_flow([('Too Many Title Words', 'stop', False),
        ('Still Too Many Title Words', 'length', False)])
    payload = dict(session_id='no-tail-after-correction', message=TITLE, web=False, client_turn_id=str(uuid4()))
    with TestClient(app) as client:
        response, events, result = submit(client, payload, stream)
    assert result is None and len(native.counted) == 1 and len(native.submitted) == 2
    assert json.loads(native.counted[0].content) == native.submitted[1]
    assert native.counted[0].headers['X-Roro-Model-Control'] == KEY
    assert repository.get_session_with_messages(payload['session_id'])['messages'] == []
    assert accounting(repository) == ([('closed', 2, 0)], (1, 0, 1000))
    assert response.status_code == (200 if stream else 422)


@pytest.mark.parametrize('stream', [False, True])
def test_epoch_change_before_tail_submit_refuses_without_unknown_native_work(setup_flow, stream):
    native, repository, controller = setup_flow([('Broken Hea', 'length', False)], epoch_changed=True)
    payload = dict(session_id='bounded-changed-engine', message=TITLE, web=False, client_turn_id=str(uuid4()))
    with TestClient(app) as client:
        response, _, result = submit(client, payload, stream)
    assert result is None and len(native.submitted) == 1
    assert repository.get_session_with_messages(payload['session_id'])['messages'] == []
    assert accounting(repository) == ([('closed', 2, 0)], (1, 0, 1000))
    assert controller.capacity()['available'] == 1 and not controller.capacity()['recovery_required']
    assert response.status_code == (200 if stream else 422)


@pytest.mark.parametrize('stream', [False, True])
def test_temporary_authority_failure_before_tail_keeps_its_own_error_category(setup_flow, monkeypatch, stream):
    native, repository, controller = setup_flow([('Broken Hea', 'length', False)])
    authorize = repository.authorize_session
    def unavailable(session_id, **kwargs):
        if kwargs.get('expected_version') is not None:
            raise AuthenticationVerificationUnavailableError('Synthetic canonical authority outage')
        return authorize(session_id, **kwargs)
    monkeypatch.setattr(repository, 'authorize_session', unavailable)
    payload = dict(session_id='bounded-auth-unavailable', message=TITLE, web=False, client_turn_id=str(uuid4()))
    with TestClient(app) as client:
        response, events, result = submit(client, payload, stream)
    assert result is None and len(native.submitted) == 1 and not native.counted
    assert (events[-1] if stream else response.json())['code'] == 'auth_unavailable'
    assert response.status_code == (200 if stream else 503)
    assert accounting(repository) == ([('closed', 1, 0)], (1, 0, 500))
    assert controller.capacity()['available'] == 1


@pytest.mark.parametrize('stream', [False, True])
def test_tail_connection_outage_is_not_a_constraint_or_auth_failure(setup_flow, stream):
    native, repository, controller = setup_flow([('Broken Hea', 'length', False)], connect_failure=True)
    payload = dict(session_id='bounded-model-outage', message=TITLE, web=False, client_turn_id=str(uuid4()))
    with TestClient(app) as client:
        response, events, result = submit(client, payload, stream)
    assert result is None and len(native.submitted) == 1
    assert response.status_code == (200 if stream else 502)
    if stream:
        assert events[-1]['code'] == 'provider_unavailable'
    else:
        assert response.json()['detail'] == 'Model provider unavailable'
    assert repository.get_session_with_messages(payload['session_id'])['messages'] == []
    assert accounting(repository) == ([('closed', 2, 0)], (1, 0, 1000))
    assert controller.capacity()['available'] == 1


@pytest.mark.parametrize('stream', [False, True])
def test_unknown_tail_completion_quarantines_the_durable_slot(setup_flow, monkeypatch, stream):
    native, repository, controller = setup_flow([('Broken Hea', 'length', False), ('rt', 'stop', True)])
    wait = MLXProvider._wait_control_completion
    async def uncertain(provider, **kwargs):
        return False if len(native.submitted) > 1 else await wait(provider, **kwargs)
    monkeypatch.setattr(MLXProvider, '_wait_control_completion', uncertain)
    payload = dict(session_id='bounded-unknown-terminal', message=TITLE, web=False, client_turn_id=str(uuid4()))
    with TestClient(app) as client:
        response, _, result = submit(client, payload, stream)
    assert result is None and response.status_code == (200 if stream else 503)
    assert repository.get_session_with_messages(payload['session_id'])['messages'] == []
    assert controller.capacity()['active'] == 1 and controller.capacity()['recovery_required']
    restarted = AdmissionController(controller.store.settings, session_factory=repository.session_factory)
    assert restarted.capacity()['recovery_required'] and restarted.capacity()['available'] == 0


@pytest.mark.parametrize('stream', [False, True])
@pytest.mark.parametrize('terminal_state', ['stopped', 'failed'])
@pytest.mark.parametrize('script, fault_index', [
    ([('Silver Lantern', 'stop', False)], 0),
    ([('Broken Hea', 'length', False), ('rt', 'stop', True)], 1),
    ([('Too Many Title Words', 'stop', False), ('Silver Lantern', 'stop', False)], 1),
    ([('Broken Hea', 'length', False), ('rt', 'stop', True), ('Silver Lantern', 'stop', False)], 2),
], ids=['initial', 'continuation', 'correction', 'post-tail-correction'])
def test_acknowledged_native_failure_never_accepts_or_quarantines_idle_capacity(
        setup_flow, stream, terminal_state, script, fault_index):
    native, repository, controller = setup_flow(script, terminal_states={fault_index: terminal_state})
    payload = dict(session_id='native-terminal-failure', message=TITLE,
                   web=False, client_turn_id=str(uuid4()))
    with TestClient(app) as client:
        response, events, result = submit(client, payload, stream)
    assert result is None
    assert response.status_code == (200 if stream else 502)
    if stream:
        assert events[-1]['code'] == 'provider_unavailable'
        assert not any(event['type'] in {'delta', 'done'} for event in events)
    else:
        assert response.json()['detail'] == 'Model provider unavailable'
    attempts = fault_index + 1
    assert len(native.submitted) == attempts
    assert repository.get_session_with_messages(payload['session_id'])['messages'] == []
    assert accounting(repository) == ([('closed', attempts, 0)], (1, 0, attempts * 500))
    capacity = controller.capacity()
    assert capacity['active'] == 0 and capacity['available'] == 1 and not capacity['recovery_required']
    restarted = AdmissionController(controller.store.settings, session_factory=repository.session_factory)
    assert restarted.capacity()['available'] == 1 and not restarted.capacity()['recovery_required']

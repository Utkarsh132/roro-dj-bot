"""Protected Stop composition with controlled native transport and isolated durable accounting."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
import json
from uuid import uuid4

import httpx
import pytest
from fastapi import Depends
from sqlalchemy import select

# Reuse isolated storage and real cookie/CSRF authentication fixtures.
from conftest import isolated_api_storage
from test_private_beta_auth import beta, sign_in
from test_steering_api import registry
from test_bounded_completion_flow import KEY, EPOCH, TITLE
from test_c18_preservation_release import FencedNative, FencedStream
from test_release_failure_matrix import accounting, stored_counts

from app.config import Settings
from app.db.models import ChatSessionModel, CopilotRequestLeaseModel as Lease
from app.main import app, get_orchestrator
from app.services.admission import AdmissionController
from app.services.chat import MLXProvider
from app.services.chat_orchestrator import ChatOrchestrator


class HeldNative(FencedNative):
    """Reuse the C18 latch/state fixture, with one held initial or tail pass."""
    def __init__(self, held_index):
        super().__init__()
        self.held_index = held_index
        self.cancel_ids = []
        self.confirmed = []

    async def __call__(self, request):
        assert request.headers['X-Roro-Model-Control'] == KEY
        path = request.url.path
        if path == '/v1/chat/completions':
            body = json.loads(request.content)
            assert body['max_tokens'] == 500 and body['temperature'] == .3
            generation = request.headers['X-Roro-Generation-ID']
            with self.lock:
                assert self.active == 0, 'new work overlapped a held native owner'
                index = len(self.submitted)
                # Record even an unexpected extra POST before refusing it, so
                # a fixture-side error cannot hide a replacement-start defect.
                self.submitted.append(body)
                self.ids.append(generation)
                assert index <= self.held_index, 'replacement started after Stop'
                self.states[generation] = 'running'
                self.active += 1
                self.peak = max(self.peak, self.active)
            if index == 0:
                text = 'Silver Lan' if self.held_index == 1 else 'Obsolete Title'
                reason = 'length' if self.held_index == 1 else 'stop'
            else:
                assert request.headers['X-Roro-Expected-Epoch'] == EPOCH
                # Existing continuation framing: the unfinished prefix's
                # boundary is echoed before the held continuation's suffix.
                text = body['messages'][-2]['content'][-32:] + 'tern'
                reason = 'stop'
            return httpx.Response(200, stream=HeldStream(self, generation, index, text, reason))
        if path.startswith('/roro/cancel/') or path.startswith('/roro/generations/'):
            generation = path.rsplit('/', 1)[-1]
            assert generation in self.states
            if path.startswith('/roro/cancel/'):
                assert generation == self.ids[self.held_index]
                self.cancel_ids.append(generation)
                self.cancel_requested.set()
            state = self.states[generation]
            terminal = state in {'completed', 'stopped', 'failed'}
            if terminal:
                self.confirmed.append((generation, state))
            return httpx.Response(200, json=dict(generation_id=generation, epoch=EPOCH,
                completion_confirmed=terminal,
                state=state if terminal else 'stopping' if self.cancel_requested.is_set() else 'running'))
        # Pinned capabilities and exact bounded token-count responses.
        return await super().__call__(request)


class HeldStream(FencedStream):
    def __init__(self, native, generation, index, text, reason):
        super().__init__(native, generation, index, text)
        self.reason = reason

    async def __aiter__(self):
        settled = False
        held = self.index == self.native.held_index
        try:
            event = {'choices': [{'delta': {'content': self.text},
                'finish_reason': None if held else self.reason}]}
            yield ('data: ' + json.dumps(event) + '\n\n').encode()
            if held:
                self.native.started.set()
                assert await asyncio.to_thread(self.native.release.wait, 8), 'test did not release owned native work'
            state = 'stopped' if held and self.native.cancel_requested.is_set() else 'completed'
            with self.native.lock:
                self.native.states[self.generation] = state
                self.native.active -= 1
                settled = True
            if held:
                self.native.held_ended.set()
            yield b'data: [DONE]\n\n'
        finally:
            if not settled:
                with self.native.lock:
                    self.native.states[self.generation] = 'failed'
                    self.native.active -= 1
                if held:
                    self.native.held_ended.set()


def install_owned_flow(beta, monkeypatch, native):
    """Use genuine authenticated request scoping; never replace it with owner A."""
    import app.main as main
    import app.services.chat_orchestrator as module
    assert get_orchestrator not in app.dependency_overrides
    config = Settings(_env_file=None, model_provider='mlx', mlx_control_key=KEY,
        mlx_url='http://127.0.0.1:9', ollama_url='http://127.0.0.1:9',
        website_session_url='http://127.0.0.1:9/api/internal/dj/session',
        durable_admission_enabled=True, copilot_bounded_continuation_enabled=True,
        copilot_max_generation_passes=4, copilot_output_tokens_per_pass=500,
        user_requests_per_minute=100, warm_model_on_start=False, env='development',
        copilot_public_signed_in=False, beta_website_auth_required=False)
    @asynccontextmanager
    async def scope(_purpose):
        async with httpx.AsyncClient(transport=httpx.MockTransport(native), trust_env=False) as client:
            yield client
    monkeypatch.setattr(main, 'settings', config)
    monkeypatch.setattr(module, 'get_provider', lambda _: MLXProvider(config, client_scope=scope))
    # Preserve real protected auth and per-request immutable owner scoping,
    # while ensuring the lifespan's real HTTP pools cannot replace our wire.
    def scoped_orchestrator(repository=Depends(main.get_private_repository)):
        return ChatOrchestrator(config, repository, drain_provider=True, mlx_client_scope=scope)
    monkeypatch.setitem(app.dependency_overrides, get_orchestrator, scoped_orchestrator)
    controller = AdmissionController(config, session_factory=beta.factory)
    monkeypatch.setattr(app.state, 'admission', controller)
    return controller


def new_payload():
    return dict(session_id=str(uuid4()), message=TITLE, role='singer',
        web=False, client_turn_id=str(uuid4()), steerable=True)


def assert_new_uuid(beta, payload):
    with beta.factory() as db:
        assert db.get(ChatSessionModel, payload['session_id']) is None


def assert_owned_empty_runtime(beta, payload, attempts):
    with beta.factory() as db:
        session = db.get(ChatSessionModel, payload['session_id'])
        assert session is not None and session.owner_id == beta.users['beta-a']
        assert session.role == 'singer' and session.version == 0
        leases = db.scalars(select(Lease).where(Lease.owner_id == beta.users['beta-a'])).all()
        assert len(leases) == 1 and leases[0].state == 'active' and leases[0].attempts == attempts
    assert stored_counts(beta, payload['session_id']) == (0, 0)


def finish_cancelled(beta, payload, native, controller, response, passes):
    events = [json.loads(line) for line in response.text.splitlines()]
    assert response.status_code == 200
    assert not any(e['type'] in {'delta', 'done'} for e in events), events
    assert len(native.submitted) == passes and len(set(native.ids)) == passes
    assert native.active == 0 and native.peak == 1 and native.held_ended.is_set()
    held_id = native.ids[native.held_index]
    assert native.cancel_ids and set(native.cancel_ids) == {held_id}
    assert native.states[held_id] == 'stopped' and (held_id, 'stopped') in native.confirmed
    assert stored_counts(beta, payload['session_id']) == (0, 0)
    assert controller.capacity()['active'] == 0 and controller.capacity()['available'] == 1
    assert controller.capacity().get('recovery_required', False) is False
    assert accounting(beta, beta.users['beta-a']) == ((1, 0, passes * 500), (passes, 1, 'closed'))
    return events


def test_authenticated_stop_during_held_native_continuation(beta, registry, monkeypatch):
    native = HeldNative(held_index=1)
    controller = install_owned_flow(beta, monkeypatch, native)
    payload = new_payload()
    assert_new_uuid(beta, payload)
    with beta.client() as owner:
        foreign = beta.client()
        _, headers = sign_in(owner)
        _, foreign_headers = sign_in(foreign, 'beta-b')
        with ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(owner.post, '/api/v1/chat/stream', json=payload, headers=headers)
            try:
                assert native.started.wait(4)
                assert len(native.submitted) == 2 and native.active == 1
                assert native.states[native.ids[0]] == 'completed'
                assert_owned_empty_runtime(beta, payload, attempts=2)
                denied = foreign.post('/api/v1/chat/turns/' + payload['client_turn_id'] + '/cancel',
                    json={'session_id': payload['session_id']}, headers=foreign_headers)
                assert denied.status_code == 404
                stopped = owner.post('/api/v1/chat/turns/' + payload['client_turn_id'] + '/cancel',
                    json={'session_id': payload['session_id']}, headers=headers)
                assert stopped.status_code == 200 and stopped.json()['status'] == 'cancelled'
                assert native.cancel_requested.wait(3)
                assert not future.done() and not native.held_ended.is_set()
                assert controller.capacity()['active'] == 1 and controller.capacity()['available'] == 0
                assert len(native.submitted) == 2
                blocked = foreign.post('/api/v1/chat/stream', json=new_payload(), headers=foreign_headers)
                assert blocked.status_code == 503 and blocked.json()['code'] == 'server_busy'
                assert accounting(beta, beta.users['beta-b']) == (None, None)
                assert_owned_empty_runtime(beta, payload, attempts=2)
            finally:
                native.release.set()
            response = future.result(5)
        events = finish_cancelled(beta, payload, native, controller, response, passes=2)
        assert any(e.get('stage') == 'continuing' for e in events)


def test_authenticated_stop_during_pending_steering_drain_starts_no_replacement(beta, registry, monkeypatch):
    native = HeldNative(held_index=0)
    controller = install_owned_flow(beta, monkeypatch, native)
    payload = new_payload()
    assert_new_uuid(beta, payload)
    instruction = dict(session_id=payload['session_id'], instruction_id=str(uuid4()),
        text='Make it two titles instead; keep the other requirements.', after_sequence=0)
    with beta.client() as owner:
        _, headers = sign_in(owner)
        with ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(owner.post, '/api/v1/chat/stream', json=payload, headers=headers)
            try:
                assert native.started.wait(4)
                assert len(native.submitted) == 1 and native.active == 1
                assert_owned_empty_runtime(beta, payload, attempts=1)
                updated = owner.post('/api/v1/chat/turns/' + payload['client_turn_id'] + '/instructions',
                    json=instruction, headers=headers)
                assert updated.status_code == 200 and updated.json()['status'] == 'updating'
                assert [x['text'] for x in updated.json()['instructions']] == [instruction['text']]
                assert native.cancel_requested.wait(3)
                assert len(native.submitted) == 1 and not native.held_ended.is_set()
                stopped = owner.post('/api/v1/chat/turns/' + payload['client_turn_id'] + '/cancel',
                    json={'session_id': payload['session_id']}, headers=headers)
                assert stopped.status_code == 200 and stopped.json()['status'] == 'cancelled'
                assert not future.done() and controller.capacity()['active'] == 1
                assert_owned_empty_runtime(beta, payload, attempts=1)
            finally:
                native.release.set()
            response = future.result(5)
        events = finish_cancelled(beta, payload, native, controller, response, passes=1)
        assert any(e['type'] == 'reset' and e['revision'] == 1 for e in events)
        assert any(e.get('stage') == 'draining' for e in events)
        turn = registry.lookup(payload['client_turn_id'], beta.users['beta-a'], payload['session_id'])
        assert turn.state == 'cancelled' and not turn.running
        assert [x.text for x in turn.snapshot()[1].instructions] == [instruction['text']]
        # A duplicate delayed acknowledgement can report cancelled truth; it
        # cannot reopen the turn or make a new native submission.
        duplicate = owner.post('/api/v1/chat/turns/' + payload['client_turn_id'] + '/instructions',
            json=instruction, headers=headers)
        assert duplicate.status_code == 200 and duplicate.json()['status'] == 'cancelled'
        assert len(native.submitted) == 1 and stored_counts(beta, payload['session_id']) == (0, 0)

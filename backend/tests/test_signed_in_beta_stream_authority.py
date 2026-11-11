"""Controlled signed website requests and acknowledged cancellation; no real model."""
import asyncio
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import json
from threading import Event
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

import app.main as main
from app.db.models import AcceptedChatTurnModel, ChatMessageModel, CopilotUsageDayModel, WebsiteIdentityModel, utc_now
from app.repositories.session_repository import SessionRepository
from app.services.active_turns import ActiveTurnRegistry
from app.services.admission import AdmissionController
from app.services.exceptions import AuthenticationError
from app.services.service_http import ServiceHttpClients
from test_signed_in_beta_activation import public_settings
from test_website_bridge import headers

TASK = 'Give exactly two original three-word song titles about a frozen canal. Titles only.'
BAD = 'Winter Canal\nFrozen Lamps'
GOOD = 'Winter Lantern Drift\nFrozen Harbour Signal'


def request(client, path, *, body=None, owner='A', method='POST'):
    raw = json.dumps(body, separators=(',', ':')).encode() if body is not None else b''
    signed = headers(path, method, raw, sub='signed-beta-owner-' + owner, sid='signed-beta-session-' + owner)
    return client.request(method, path, content=raw, headers={'Content-Type': 'application/json', **signed})


@pytest.fixture
def signed_beta(isolated_api_storage, monkeypatch):
    config = public_settings()
    monkeypatch.setattr(main, 'settings', config)
    repository = SessionRepository(isolated_api_storage.session_factory)
    main.app.dependency_overrides.pop(main.get_current_auth, None)
    main.app.dependency_overrides[main.get_repository] = lambda: repository
    controller = AdmissionController(config, session_factory=repository.session_factory)
    monkeypatch.setattr(main.app.state, 'admission', controller)
    monkeypatch.setattr(main.app.state, 'active_turns', ActiveTurnRegistry())
    authority = {'A': 'active', 'B': 'active'}
    def authority_response(req):
        encoded = req.headers['x-roro-bridge-assertion']
        claims = json.loads(base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)))
        owner = claims['sub'].removeprefix('signed-beta-owner-')
        state = authority[owner]
        if state == 'unavailable':
            raise httpx.ConnectError('Synthetic authority outage', request=req)
        if state == 'revoked':
            return httpx.Response(200, json={'active': False})
        return httpx.Response(200, json=dict(active=True, sub=claims['sub'], sid=claims['sid'],
            handle='Synthetic ' + owner, expires_at=(utc_now() + timedelta(hours=1)).isoformat(),
            copilot={'enabled': True, 'beta_required': False, 'approved': True}))
    monkeypatch.setattr(main.app.state, 'service_http_factory', lambda: ServiceHttpClients(
        sync_client_factory=lambda **kwargs: httpx.Client(transport=httpx.MockTransport(authority_response), **kwargs)), raising=False)
    return SimpleNamespace(config=config, repository=repository, factory=repository.session_factory,
                           controller=controller, authority=authority)


@pytest.mark.parametrize('stage', ['initial', 'correction'])
@pytest.mark.parametrize('failure,code', [('disabled', 'copilot_disabled'), ('revoked', 'auth_expired'), ('unavailable', 'auth_unavailable')])
def test_authority_change_during_prefill_cancels_before_completion_and_holds_budget(signed_beta, monkeypatch, stage, failure, code):
    import app.services.chat_orchestrator as module
    entered, cancellation, terminal = Event(), Event(), Event()
    invocations = []
    held_index = 0 if stage == 'initial' else 1
    class Provider:
        name = 'controlled-signed-in-beta'
        async def stream(self, _, message):
            index = len(invocations)
            invocations.append(message)
            if index < held_index:
                yield BAD
            elif index == held_index:
                entered.set()
                assert await asyncio.to_thread(terminal.wait, 8)
                if not cancellation.is_set():
                    yield GOOD
            else:
                yield GOOD
        async def cancel_generation(self):
            cancellation.set()
            assert await asyncio.to_thread(terminal.wait, 8)
            return True
    monkeypatch.setattr(module, 'get_provider', lambda *args, **kwargs: Provider())
    payload = dict(session_id='beta-authority-' + stage + '-' + failure, message=TASK,
        web=False, client_turn_id=str(uuid4()), steerable=True)
    with TestClient(main.app, base_url='https://testserver', client=('127.0.0.1', 40000)) as client:
        # The real signed bridge accepts both eligible identities without an
        # invitation. Anonymous requests and old DJ password routes stay denied.
        assert client.get('/api/v1/auth/me').status_code == 401
        assert request(client, '/api/v1/auth/me', method='GET', owner='A').status_code == 200
        assert request(client, '/api/v1/auth/me', method='GET', owner='B').status_code == 200
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(request, client, '/api/v1/chat/stream', body=payload)
            try:
                assert entered.wait(4)
                assert signed_beta.controller.capacity()['active'] == 1
                foreign_cancel = request(client, '/api/v1/chat/turns/' + payload['client_turn_id'] + '/cancel',
                    body={'session_id': payload['session_id']}, owner='B')
                assert foreign_cancel.status_code == 404
                foreign_update = request(client, '/api/v1/chat/turns/' + payload['client_turn_id'] + '/instructions',
                    body={'session_id': payload['session_id'], 'instruction_id': str(uuid4()),
                          'text': 'Change this foreign answer.', 'after_sequence': 0}, owner='B')
                assert foreign_update.status_code == 404
                if failure == 'disabled':
                    signed_beta.config.copilot_enabled = False
                else:
                    signed_beta.authority['A'] = failure
                # Cancellation must be requested while the provider is still
                # waiting, not inferred from eventual terminal/no-save.
                assert cancellation.wait(4)
                assert not future.done() and signed_beta.controller.capacity()['active'] == 1
                with signed_beta.factory() as db:
                    assert db.scalar(select(func.count()).select_from(ChatMessageModel)) == 0
            finally:
                terminal.set()
            response = future.result(5)
        events = [json.loads(line) for line in response.text.splitlines()]
        assert events[-1]['type'] == 'error' and events[-1]['code'] == code
        assert not any(event['type'] in {'delta', 'done'} for event in events)
        assert signed_beta.controller.capacity()['active'] == 0
        with signed_beta.factory() as db:
            owner = db.get(WebsiteIdentityModel, 'signed-beta-owner-A').user_id
            used = db.scalar(select(CopilotUsageDayModel).where(CopilotUsageDayModel.scope == 'account:' + owner))
            assert (used.requests, used.reserved_output_tokens, used.charged_output_tokens) == (1, 0, (held_index + 1) * 500)
            assert db.scalar(select(func.count()).select_from(AcceptedChatTurnModel)) == 0
        # Recovery does not reset the failed request's accounting or history.
        signed_beta.config.copilot_enabled = True
        signed_beta.authority['A'] = 'active'
        accepted = request(client, '/api/v1/chat/stream', body={**payload,
            'session_id': payload['session_id'] + '-recovered', 'client_turn_id': str(uuid4())})
        recovered = [json.loads(line) for line in accepted.text.splitlines()]
        assert recovered[-1]['type'] == 'done' and recovered[-1]['response']['reply'] == GOOD
        with signed_beta.factory() as db:
            assert db.scalar(select(func.count()).select_from(ChatMessageModel)) == 2
            assert db.scalar(select(func.count()).select_from(AcceptedChatTurnModel)) == 1
            used = db.scalar(select(CopilotUsageDayModel).where(CopilotUsageDayModel.scope == 'account:' + owner))
            assert (used.requests, used.reserved_output_tokens, used.charged_output_tokens) == (2, 0, (held_index + 2) * 500)


@pytest.mark.asyncio
async def test_continuous_chunks_do_not_reset_authority_poll_clock(monkeypatch):
    import app.services.chat_orchestrator as module
    now, checked, delivered = [0.0], [], []
    cancellation, terminal = asyncio.Event(), asyncio.Event()
    monkeypatch.setattr(module, 'time', SimpleNamespace(monotonic=lambda: now[0]))
    async def authorize():
        checked.append(now[0])
        if now[0] >= 1:
            raise AuthenticationError('Synthetic live authority denial')
    class Provider:
        async def stream(self, *_):
            for _ in range(100):
                await asyncio.sleep(0)
                if cancellation.is_set():
                    await terminal.wait()
                    return
                now[0] += 0.2
                yield 'private provisional content'
        async def cancel_generation(self):
            cancellation.set()
            await terminal.wait()
            return True
    async def consume():
        async for text in module.authorized_extra_text(Provider(), None, 'synthetic', authorize):
            delivered.append((now[0], text))
    task = asyncio.create_task(consume())
    try:
        await asyncio.wait_for(cancellation.wait(), 2)
        assert not task.done()
        denied_at = checked[-1]
        assert denied_at >= 1 and len(delivered) < 100
        assert all(at < denied_at for at, _ in delivered)
    finally:
        terminal.set()
    with pytest.raises(AuthenticationError):
        await task
    assert len(checked) >= 2

"""Synthetic shared-storage admission; no provider, original DB or paid service."""
import asyncio
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import hashlib
import json
from threading import Barrier, Event
from types import SimpleNamespace
from uuid import uuid4

import pytest
import httpx
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

from app.config import Settings
from app.db.models import (CopilotRequestLeaseModel as Lease, CopilotUsageDayModel as Usage,
                           UserModel, utc_now)
from app.main import app, settings as app_settings
from app.services.admission import AdmissionController, RequestLimitError, reserve_generation_pass
from app.services.auth import AuthService, DUMMY_HASH
from app.services.durable_admission import request_binding
from app.services.generation_lifecycle import ProviderDrainError
from test_private_beta_auth import beta, chat, sign_in


@pytest.fixture
def gate(isolated_api_storage):
    factory = isolated_api_storage.session_factory
    with factory() as db, db.begin():
        db.add(UserModel(id='other-account', username='other-synthetic', password_hash=DUMMY_HASH))
    config = Settings(_env_file=None, durable_admission_enabled=True)
    now = [1793100000.0]
    def controller(**changes):
        value = AdmissionController(config.model_copy(update=changes), session_factory=factory)
        value.store.clock = lambda: now[0]
        return value
    return SimpleNamespace(factory=factory, config=config, now=now, controller=controller,
                           owner=isolated_api_storage.auth.user_id, foreign='other-account')


def acquire(gate, controller, owner=None, turn='turn', fingerprint='f' * 64):
    owner = owner or gate.owner
    key, fp = request_binding(owner, 'synthetic-session', turn, fingerprint)
    return controller.acquire(owner, dedupe_key=key, request_fingerprint=fp)


def usage(gate, scope=None):
    with gate.factory() as db:
        row = db.get(Usage, (scope or 'account:' + gate.owner, gate.controller().store._day(gate.now[0])))
        return None if row is None else (row.requests, row.reserved_output_tokens, row.charged_output_tokens)


def test_two_controllers_atomically_share_one_slot_and_busy_does_not_charge(gate):
    controllers = [gate.controller(), gate.controller()]
    barrier = Barrier(2)
    def run(index):
        barrier.wait()
        try:
            return acquire(gate, controllers[index], [gate.owner, gate.foreign][index])
        except RequestLimitError as exc:
            return exc
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(run, range(2)))
    permits = [r for r in results if not isinstance(r, Exception)]
    failures = [r for r in results if isinstance(r, RequestLimitError)]
    assert len(permits) == len(failures) == 1
    assert failures[0].code == 'server_busy'
    assert all(c.capacity()['active'] == 1 and c.capacity()['available'] == 0 for c in controllers)
    assert usage(gate, 'global') == (1, 2000, 0)
    permits[0].release()
    assert controllers[1].capacity()['available'] == 1
    assert usage(gate, 'global') == (1, 0, 0)


def test_restart_and_elapsed_time_cannot_release_unacknowledged_native_work(gate):
    original = gate.controller()
    permit = acquire(gate, original)
    original.store.reserve_pass(permit.lease_id, permit.ownership_token)
    gate.now[0] += 7 * 86400
    restarted = gate.controller()
    assert restarted.capacity()['available'] == 0
    with pytest.raises(RequestLimitError, match='still running'):
        acquire(gate, restarted, turn='another')
    with pytest.raises(ValueError):
        restarted.store.reconcile_after_verified_provider_idle(permit.lease_id)
    with pytest.raises(ValueError):
        restarted.store.reconcile_after_verified_provider_idle('wrong-lease', confirmed_native_idle=True)
    restarted.store.reconcile_after_verified_provider_idle(permit.lease_id, confirmed_native_idle=True)
    assert restarted.capacity()['available'] == 1
    assert original.store.release(permit.lease_id, permit.ownership_token)


@pytest.mark.asyncio
async def test_drain_failure_quarantines_before_context_can_release(gate):
    controller = gate.controller()
    permit = acquire(gate, controller)
    with pytest.raises(ProviderDrainError):
        async with permit:
            await reserve_generation_pass()
            raise ProviderDrainError('synthetic unknown terminal')
    restarted = gate.controller()
    assert restarted.capacity()['active'] == 1 and restarted.capacity()['recovery_required']
    with pytest.raises(RequestLimitError) as failure:
        acquire(gate, restarted, gate.foreign)
    assert failure.value.code == 'generation_recovery_required'
    assert usage(gate) == (1, 2000, 0)
    restarted.store.reconcile_after_verified_provider_idle(permit.lease_id, confirmed_native_idle=True)
    assert usage(gate) == (1, 0, 500)


def test_duplicate_retry_does_not_double_charge_request_or_reset_pass_budget(gate):
    controller = gate.controller()
    first = acquire(gate, controller)
    controller.store.reserve_pass(first.lease_id, first.ownership_token)
    first.release()
    second = acquire(gate, gate.controller())
    assert second.lease_id == first.lease_id and second.ownership_token != first.ownership_token
    assert not controller.store.release(first.lease_id, first.ownership_token)
    for _ in range(3):
        controller.store.reserve_pass(second.lease_id, second.ownership_token)
    with pytest.raises(RequestLimitError) as failure:
        controller.store.reserve_pass(second.lease_id, second.ownership_token)
    assert failure.value.code == 'turn_budget_exhausted'
    second.release()
    assert usage(gate) == (1, 0, 2000)
    with pytest.raises(RequestLimitError):
        acquire(gate, gate.controller())
    assert usage(gate) == (1, 0, 2000)


def test_request_id_reuse_with_changed_payload_is_not_a_new_quota_entry(gate):
    first = acquire(gate, gate.controller())
    first.release()
    with pytest.raises(RequestLimitError) as failure:
        acquire(gate, gate.controller(), fingerprint='a' * 64)
    assert failure.value.code == 'request_conflict'
    assert usage(gate) == (1, 0, 0)


def test_closed_preparation_retries_cannot_run_forever_under_one_request_charge(gate):
    controller = gate.controller(user_requests_per_minute=100)
    for _ in range(4):
        acquire(gate, controller).release()
    with pytest.raises(RequestLimitError) as failure:
        acquire(gate, controller)
    assert failure.value.code == 'turn_retry_exhausted'
    assert usage(gate) == (1, 0, 0)


def test_account_daily_budget_is_private_and_global_stop_is_shared(gate):
    controller = gate.controller(copilot_daily_requests=1)
    acquire(gate, controller).release()
    with pytest.raises(RequestLimitError) as failure:
        acquire(gate, controller, turn='second')
    assert failure.value.code == 'daily_quota_exhausted' and failure.value.retry_after > 0
    other = acquire(gate, controller, gate.foreign)
    other.release()
    assert usage(gate) == (1, 0, 0)
    stopped = gate.controller(copilot_global_daily_requests=2)
    with pytest.raises(RequestLimitError) as failure:
        acquire(gate, stopped, turn='third')
    assert failure.value.code == 'global_usage_stop'
    assert usage(gate, 'global') == (2, 0, 0)


def test_token_reservation_and_burst_survive_controller_restart(gate):
    controller = gate.controller(user_requests_per_minute=1, copilot_daily_output_tokens=2000)
    first = acquire(gate, controller)
    controller.store.reserve_pass(first.lease_id, first.ownership_token)
    first.release()
    restarted = gate.controller(user_requests_per_minute=1, copilot_daily_output_tokens=2000)
    # Remaining token budget cannot reserve another full bounded request.
    with pytest.raises(RequestLimitError) as failure:
        acquire(gate, restarted, turn='second')
    assert failure.value.code == 'daily_quota_exhausted'
    restarted = gate.controller(user_requests_per_minute=1)
    with pytest.raises(RequestLimitError) as failure:
        acquire(gate, restarted, turn='second')
    assert failure.value.code == 'rate_limited'
    gate.now[0] += 60
    acquire(gate, restarted, turn='second').release()


def test_database_outage_fails_closed_without_local_fallback(gate):
    controller = gate.controller()
    def offline():
        raise OperationalError('synthetic', {}, Exception('offline'))
    controller.store.factory = offline
    assert controller.capacity()['available'] == 0
    with pytest.raises(RequestLimitError) as failure:
        acquire(gate, controller)
    assert failure.value.code == 'admission_unavailable'
    assert usage(gate) is None


@pytest.mark.asyncio
async def test_cancelled_acquisition_joins_transaction_and_releases_unused_slot(gate, monkeypatch):
    controller = gate.controller()
    started, finish = Event(), Event()
    original = controller.acquire
    def slow(*args, **kwargs):
        started.set()
        assert finish.wait(3)
        return original(*args, **kwargs)
    monkeypatch.setattr(controller, 'acquire', slow)
    key, fp = request_binding(gate.owner, 'session', 'turn', 'f' * 64)
    work = asyncio.create_task(controller.acquire_chat(gate.owner, dedupe_key=key, request_fingerprint=fp))
    assert await asyncio.to_thread(started.wait, 2)
    work.cancel()
    finish.set()
    with pytest.raises(asyncio.CancelledError):
        await work
    assert controller.capacity()['available'] == 1
    assert usage(gate) == (1, 0, 0)


@pytest.mark.parametrize('streaming', [False, True])
def test_accepted_replay_while_host_busy_does_not_consume_quota(beta, monkeypatch, streaming):
    config = Settings(_env_file=None, durable_admission_enabled=True, user_requests_per_minute=100)
    controller = AdmissionController(config, session_factory=beta.factory)
    monkeypatch.setattr(app.state, 'admission', controller)
    with beta.client() as client:
        _, headers = sign_in(client)
        turn = str(uuid4())
        first = chat(client, 'durable-replay', headers, stream=streaming, turn=turn)
        assert first.status_code == 200, first.text
        busy = controller.acquire(beta.users['beta-b'])
        replay = chat(client, 'durable-replay', headers, stream=streaming, turn=turn)
        assert replay.status_code == 200, replay.text
        payload = json.loads(replay.text.splitlines()[-1])['response'] if streaming else replay.json()
        assert payload['performance']['idempotency_replay'] == 1
        with beta.factory() as db:
            row = db.scalar(select(Usage).where(Usage.scope == 'account:' + beta.users['beta-a']))
            assert row.requests == 1 and row.charged_output_tokens == 0
        busy.release()
        assert client.post('/api/v1/auth/logout', headers=headers).status_code == 200
        assert chat(client, 'durable-replay', headers, stream=streaming, turn=turn).status_code == 401


@pytest.mark.parametrize('streaming', [False, True])
def test_replay_retains_burst_protection_without_new_compute_or_daily_charge(beta, monkeypatch, streaming):
    import app.services.chat_orchestrator as module
    config = Settings(_env_file=None, durable_admission_enabled=True, user_requests_per_minute=4)
    controller = AdmissionController(config, session_factory=beta.factory)
    monkeypatch.setattr(app.state, 'admission', controller)
    generated = []
    class Provider:
        name = 'replay-rate-fixture'
        async def stream(self, _, message):
            generated.append(message)
            yield 'Release controls how quickly gain reduction recovers.'
    monkeypatch.setattr(module, 'get_provider', lambda _: Provider())
    with beta.client() as client:
        _, headers = sign_in(client)
        turn = str(uuid4())
        def submit():
            return chat(client, 'durable-replay-rate', headers, stream=streaming, turn=turn,
                        message='Explain compressor release in one concise sentence.')
        first = submit()
        assert first.status_code == 200, first.text
        assert len(generated) == 1
        for _ in range(3):
            replay = submit()
            assert replay.status_code == 200, replay.text
            result = json.loads(replay.text.splitlines()[-1])['response'] if streaming else replay.json()
            assert result['performance']['idempotency_replay'] == 1
            assert result['reply'] == 'Release controls how quickly gain reduction recovers.'
        blocked = submit()
        assert blocked.status_code == 429 and blocked.json()['code'] == 'rate_limited'
        assert int(blocked.headers['retry-after']) > 0
        assert 'application/x-ndjson' not in blocked.headers.get('content-type', '')
        assert len(generated) == 1
        with beta.factory() as db:
            counter = db.scalar(select(Usage).where(Usage.scope == 'account:' + beta.users['beta-a']))
            assert (counter.requests, counter.reserved_output_tokens, counter.charged_output_tokens) == (1, 0, 500)
            lease = db.scalar(select(Lease).where(Lease.owner_id == beta.users['beta-a']))
            assert lease.attempts == lease.admissions == 1
        history = beta.repository.get_session_with_messages('durable-replay-rate')['messages']
        assert len(history) == 2


def test_public_signed_in_policy_requires_durability_and_blocks_legacy_login(gate):
    with pytest.raises(ValueError):
        Settings(_env_file=None, copilot_public_signed_in=True)
    with pytest.raises(ValueError):
        Settings(_env_file=None, copilot_public_signed_in=True, durable_admission_enabled=True, beta_website_auth_required=True)
    public = Settings(_env_file=None, copilot_public_signed_in=True, durable_admission_enabled=True,
        website_bridge_secret='synthetic-public-bridge-key-at-least-32-characters',
        model_provider='mlx', mlx_url='http://127.0.0.1:9',
        mlx_control_key='synthetic-public-model-key-at-least-32-characters', voice_enabled=False)
    service = AuthService(gate.factory, public)
    service.authorize_copilot('website')
    from app.services.exceptions import CopilotAccessError
    for client in ('native', 'web'):
        with pytest.raises(CopilotAccessError) as failure:
            service.authorize_copilot(client)
        assert failure.value.code == 'website_login_required'


@pytest.mark.parametrize('policy,outcome', [
    ({'enabled': True, 'beta_required': False, 'approved': True}, 'accepted'),
    ({'enabled': True, 'beta_required': True, 'approved': True}, 'unavailable'),
    ({'enabled': False, 'beta_required': False, 'approved': True}, 'copilot_disabled'),
    ({'enabled': True, 'beta_required': False, 'approved': False}, 'beta_not_approved'),
    (None, 'unavailable'),
])
def test_public_bridge_requires_explicit_website_policy_without_allowlist(gate, policy, outcome):
    from app.services.website_bridge import WebsiteBridge
    from app.services.exceptions import AuthenticationVerificationUnavailableError, CopilotAccessError
    config = Settings(_env_file=None, durable_admission_enabled=True, copilot_public_signed_in=True,
        website_bridge_secret='synthetic-public-bridge-key-at-least-32-characters',
        model_provider='mlx', mlx_url='http://127.0.0.1:9',
        mlx_control_key='synthetic-public-model-key-at-least-32-characters', voice_enabled=False)
    body = dict(active=True, sub='immutable-website-id', sid='immutable-session-id', handle='Synthetic',
                expires_at=(utc_now() + timedelta(hours=1)).isoformat())
    if policy is not None:
        body['copilot'] = policy
    with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, json=body))) as client:
        @contextmanager
        def scope():
            yield client
        bridge = WebsiteBridge(gate.factory, config, client_scope=scope)
        if outcome == 'accepted':
            assert bridge.validate_session(body['sub'], body['sid'])['copilot']['approved']
        elif outcome == 'unavailable':
            with pytest.raises(AuthenticationVerificationUnavailableError):
                bridge.validate_session(body['sub'], body['sid'])
        else:
            with pytest.raises(CopilotAccessError) as failure:
                bridge.validate_session(body['sub'], body['sid'])
            assert failure.value.code == outcome


def test_release_capabilities_do_not_advertise_live_recording():
    with TestClient(app) as client:
        result = client.get('/api/v1/capabilities').json()
    assert result['voice_input_mode'] == 'existing_file'
    assert 'live_microphone_capture' in result['excluded']
    assert 'prerecorded_transcription' in result['conditional']
    assert 'audio_analysis' in result['available']

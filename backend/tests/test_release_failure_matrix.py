"""Controlled-provider HTTP races, not actual-model/device/capacity acceptance.

Every identity, database, latch and process belongs to an isolated test. The
provider waits on a terminal latch so cancellation acknowledgements cannot be
mistaken for completed cleanup or released native capacity.
"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
import multiprocessing
from threading import Event
from uuid import uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import sessionmaker

from app.config import Settings
from app.db.models import (AcceptedChatTurnModel, AuthSessionModel, ChatMessageModel,
                           CopilotRequestLeaseModel as Lease, CopilotUsageDayModel as Usage, utc_now)
from app.db.session import build_engine
from app.main import app, settings as app_settings
from app.services.admission import AdmissionController, RequestLimitError
from test_private_beta_auth import beta, sign_in
from test_steering_api import registry


TASK = 'Give exactly two original three-word song titles about a frozen canal. Titles only.'
BAD = 'Winter Canal\nFrozen Lamps'
GOOD = 'Winter Lantern Drift\nFrozen Harbour Signal'


def install_gate(beta, monkeypatch, *, passes=4):
    config = Settings(_env_file=None, model_provider='fallback', warm_model_on_start=False,
                      durable_admission_enabled=True, copilot_max_generation_passes=passes,
                      user_requests_per_minute=100)
    controller = AdmissionController(config, session_factory=beta.factory)
    monkeypatch.setattr(app.state, 'admission', controller)
    return controller


def controlled_correction(monkeypatch):
    import app.services.chat_orchestrator as module
    entered, terminal = Event(), Event()
    requests = []
    class Provider:
        name = 'release-correction-fixture'
        async def stream(self, _, message):
            index = len(requests)
            requests.append(message)
            if index == 0:
                yield BAD
            else:
                entered.set()
                # Initial/corrected titles are buffered. No rejected fragment
                # may escape even while this owned provider is being drained.
                yield GOOD[:12]
                assert await asyncio.to_thread(terminal.wait, 8)
                yield GOOD[12:]
    monkeypatch.setattr(module, 'get_provider', lambda _: Provider())
    return entered, terminal, requests


def payload(session):
    return dict(session_id=session, message=TASK, web=False, client_turn_id=str(uuid4()), steerable=True)


def events(response):
    return [json.loads(line) for line in response.text.splitlines()]


def stored_counts(beta, session):
    with beta.factory() as db:
        return (db.scalar(select(func.count()).select_from(ChatMessageModel).where(ChatMessageModel.session_id == session)),
                db.scalar(select(func.count()).select_from(AcceptedChatTurnModel).where(AcceptedChatTurnModel.session_id == session)))


def accounting(beta, owner):
    with beta.factory() as db:
        usage = db.scalar(select(Usage).where(Usage.scope == 'account:' + owner))
        lease = db.scalar(select(Lease).where(Lease.owner_id == owner))
        return ((usage.requests, usage.reserved_output_tokens, usage.charged_output_tokens) if usage else None,
                (lease.attempts, lease.admissions, lease.state) if lease else None)


def test_stop_during_owned_correction_holds_slot_until_terminal_and_saves_nothing(beta, registry, monkeypatch):
    controller = install_gate(beta, monkeypatch)
    entered, terminal, requests = controlled_correction(monkeypatch)
    # One application lifespan, two independent cookie jars. Entering the same
    # global ASGI app twice would create an artificial overlapping shutdown.
    with beta.client() as owner:
        foreign = beta.client()
        _, owner_headers = sign_in(owner)
        _, foreign_headers = sign_in(foreign, 'beta-b')
        request = payload('release-stop-correcting')
        with ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(owner.post, '/api/v1/chat/stream', json=request, headers=owner_headers)
            try:
                assert entered.wait(4)
                assert len(requests) == 2 and controller.capacity()['active'] == 1
                denied = foreign.post(f"/api/v1/chat/turns/{request['client_turn_id']}/cancel",
                    json={'session_id': request['session_id']}, headers=foreign_headers)
                assert denied.status_code == 404
                cancelled = owner.post(f"/api/v1/chat/turns/{request['client_turn_id']}/cancel",
                    json={'session_id': request['session_id']}, headers=owner_headers)
                assert cancelled.status_code == 200 and cancelled.json()['status'] == 'cancelled'
                assert not future.done()
                assert controller.capacity()['active'] == 1 and controller.capacity()['available'] == 0
                busy = foreign.post('/api/v1/chat/stream', json=payload('release-foreign-busy'), headers=foreign_headers)
                assert busy.status_code == 503 and busy.json()['code'] == 'server_busy'
                assert int(busy.headers['retry-after']) > 0
                assert accounting(beta, beta.users['beta-b']) == (None, None)
                assert stored_counts(beta, request['session_id']) == (0, 0)
            finally:
                terminal.set()
            result = future.result(5)
        records = events(result)
        assert any(e.get('stage') == 'correcting' for e in records)
        assert not any(e['type'] in {'delta', 'done'} for e in records)
        assert len(requests) == 2 and stored_counts(beta, request['session_id']) == (0, 0)
        assert controller.capacity()['active'] == 0 and controller.capacity()['available'] == 1
        assert accounting(beta, beta.users['beta-a']) == ((1, 0, 1000), (2, 1, 'closed'))


def test_steering_during_correction_cannot_reset_total_generation_budget(beta, registry, monkeypatch):
    controller = install_gate(beta, monkeypatch, passes=2)
    entered, terminal, requests = controlled_correction(monkeypatch)
    with beta.client() as owner:
        _, headers = sign_in(owner)
        request = payload('release-steer-budget')
        instruction = dict(session_id=request['session_id'], instruction_id=str(uuid4()),
                           text='Make it three instead.', after_sequence=0)
        with ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(owner.post, '/api/v1/chat/stream', json=request, headers=headers)
            try:
                assert entered.wait(4)
                ack = owner.post(f"/api/v1/chat/turns/{request['client_turn_id']}/instructions",
                                 json=instruction, headers=headers)
                assert ack.status_code == 200 and ack.json()['status'] == 'updating'
                assert controller.capacity()['active'] == 1 and len(requests) == 2
            finally:
                terminal.set()
            result = future.result(5)
        records = events(result)
        assert records[-1]['type'] == 'error' and records[-1]['code'] == 'turn_budget_exhausted'
        assert records[-1]['status'] == 429 and records[-1]['retry_after'] > 0
        reset = next(e for e in records if e['type'] == 'reset')
        assert reset['revision'] == 1 and reset['instructions'] == ack.json()['instructions']
        assert not any(e['type'] in {'delta', 'done'} for e in records)
        assert len(requests) == 2 and stored_counts(beta, request['session_id']) == (0, 0)
        assert accounting(beta, beta.users['beta-a']) == ((1, 0, 1000), (2, 1, 'closed'))
        retry = owner.post('/api/v1/chat/stream', json={**request, 'instructions': ack.json()['instructions']}, headers=headers)
        assert retry.status_code == 429 and retry.json()['code'] == 'turn_budget_exhausted'
        assert len(requests) == 2 and controller.capacity()['available'] == 1
        assert accounting(beta, beta.users['beta-a']) == ((1, 0, 1000), (2, 1, 'closed'))


@pytest.mark.parametrize('revocation,code', [('expiry', 'auth_expired'), ('logout', 'auth_expired'), ('kill', 'copilot_disabled')])
def test_revocation_during_correction_never_delivers_or_saves_private_answer(beta, registry, monkeypatch, revocation, code):
    from datetime import timedelta
    controller = install_gate(beta, monkeypatch)
    entered, terminal, requests = controlled_correction(monkeypatch)
    with beta.client() as owner:
        _, headers = sign_in(owner)
        request = payload('release-correction-' + revocation)
        with ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(owner.post, '/api/v1/chat/stream', json=request, headers=headers)
            try:
                assert entered.wait(4)
                if revocation == 'expiry':
                    with beta.factory() as db, db.begin():
                        for row in db.scalars(select(AuthSessionModel).where(AuthSessionModel.user_id == beta.users['beta-a'])):
                            row.expires_at = utc_now() - timedelta(seconds=1)
                elif revocation == 'logout':
                    assert owner.post('/api/v1/auth/logout', headers=headers).status_code == 200
                else:
                    monkeypatch.setattr(app_settings, 'copilot_enabled', False)
                assert controller.capacity()['active'] == 1 and not future.done()
            finally:
                terminal.set()
            result = future.result(5)
        records = events(result)
        assert records[-1]['type'] == 'error' and records[-1]['code'] == code
        assert not any(e['type'] in {'delta', 'done'} for e in records)
        assert stored_counts(beta, request['session_id']) == (0, 0)
        assert len(requests) == 2 and controller.capacity()['available'] == 1
        assert accounting(beta, beta.users['beta-a']) == ((1, 0, 1000), (2, 1, 'closed'))


def _multiprocess_acquire(url, owner, index, go, release, result):
    """Spawn target receives only a fresh synthetic DB URL and test latches."""
    engine = build_engine(url)
    factory = sessionmaker(engine, expire_on_commit=False)
    config = Settings(_env_file=None, model_provider='fallback', warm_model_on_start=False,
                      durable_admission_enabled=True)
    controller = AdmissionController(config, session_factory=factory)
    permit = None
    try:
        result.put(('ready', index))
        if not go.wait(10):
            raise AssertionError('synthetic start latch timed out')
        try:
            permit = controller.acquire(owner)
        except RequestLimitError as exc:
            result.put(('busy', index, exc.status_code, exc.code))
        else:
            result.put(('acquired', index))
            if not release.wait(10):
                raise AssertionError('synthetic terminal latch timed out')
    finally:
        if permit is not None:
            permit.release()
        engine.dispose()


def test_separate_processes_share_exactly_one_sqlite_admission_slot(beta):
    # Spawn, rather than fork live app threads/connections. Child imports inherit
    # the isolated pytest startup DB/fallback/warm=false environment. They never
    # call HTTP, run a model or write to any original database.
    context = multiprocessing.get_context('spawn')
    go, release, result = context.Event(), context.Event(), context.Queue()
    url = str(beta.factory.kw['bind'].url)
    owners = [beta.users['beta-a'], beta.users['beta-b']]
    children = [context.Process(target=_multiprocess_acquire, args=(url, owners[i], i, go, release, result)) for i in range(2)]
    for child in children:
        child.start()
    try:
        assert sorted(result.get(timeout=12) for _ in range(2)) == [('ready', 0), ('ready', 1)]
        go.set()
        outcomes = [result.get(timeout=12) for _ in range(2)]
        assert sum(item[0] == 'acquired' for item in outcomes) == 1, outcomes
        assert sum(item[0] == 'busy' and item[2:] == (503, 'server_busy') for item in outcomes) == 1, outcomes
        config = Settings(_env_file=None, durable_admission_enabled=True)
        controller = AdmissionController(config, session_factory=beta.factory)
        assert controller.capacity()['active'] == 1 and controller.capacity()['available'] == 0
        with beta.factory() as db:
            counter = db.scalar(select(Usage).where(Usage.scope == 'global'))
            assert counter.requests == 1 and counter.reserved_output_tokens == 2000
    finally:
        go.set()
        release.set()
        for child in children:
            child.join(timeout=10)
            if child.is_alive():
                child.terminate()  # Only these explicitly owned synthetic children.
                child.join(timeout=3)
        result.close()
    assert all(child.exitcode == 0 for child in children)
    assert controller.capacity()['available'] == 1

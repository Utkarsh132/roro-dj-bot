"""Controlled local DB waits must not stop the async control/request loop."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import aclosing
from threading import Event, Thread
from uuid import uuid4

import pytest

from app.config import Settings
from app.main import app
from app.schemas import ChatRequest
from app.services.active_turns import ActiveTurn, ActiveTurnRegistry
from app.services.admission import AdmissionController, RequestLimitError, reserve_generation_pass
from app.services.generation_lifecycle import ProviderDrainError, drained_provider_text
from test_durable_copilot_admission import gate, acquire
from test_private_beta_auth import beta, sign_in, chat


@pytest.mark.asyncio
@pytest.mark.parametrize('operation', ['rate', 'release', 'quarantine', 'capacity'])
async def test_blocked_durable_worker_keeps_loop_and_stop_live_and_joins_cancel(gate, monkeypatch, operation):
    controller = gate.controller()
    permit = acquire(gate, controller)
    started, finish = Event(), Event()
    name = {'rate': 'consume_rate', 'release': 'release', 'quarantine': 'quarantine', 'capacity': 'capacity'}[operation]
    original = getattr(controller.store, name)
    def blocked(*args):
        started.set()
        assert finish.wait(5), 'test worker was not released'
        return original(*args)
    monkeypatch.setattr(controller.store, name, blocked)
    work = asyncio.create_task({
        'rate': lambda: controller.consume_rate_async(gate.owner),
        'release': permit.release_async,
        'quarantine': controller.quarantine_generation_async,
        'capacity': controller.capacity_async,
    }[operation]())
    try:
        assert await asyncio.to_thread(started.wait, 2)
        turn = ActiveTurn(ChatRequest(session_id='async-stop', message='Explain headroom.',
            client_turn_id=str(uuid4())), gate.owner)
        stopped = await asyncio.wait_for(asyncio.to_thread(turn.cancel), 1)
        assert stopped['status'] == 'cancelled'
        beats = []
        for _ in range(4):
            await asyncio.sleep(.005)
            beats.append(1)
        assert len(beats) == 4 and not work.done()
        work.cancel()
        await asyncio.sleep(0)
        work.cancel()
        await asyncio.sleep(0)
        assert not work.done(), 'cancelled caller abandoned its DB worker'
        other = gate.controller()
        assert (await other.capacity_async())['active'] == 1
        if operation == 'release':
            assert not permit.released
        if operation == 'quarantine':
            await permit.release_async()
            assert not permit.released
        finish.set()
        with pytest.raises(asyncio.CancelledError):
            await work
        if operation == 'release':
            assert permit.released and (await other.capacity_async())['available'] == 1
        elif operation == 'quarantine':
            state = await other.capacity_async()
            assert state['recovery_required'] and state['active'] == 1 and not permit.released
        else:
            await permit.release_async()
            assert (await other.capacity_async())['available'] == 1
    finally:
        finish.set()
        if not work.done():
            await asyncio.gather(work, return_exceptions=True)


def test_real_sqlite_writer_wait_allows_http_health_and_owned_stop(beta, monkeypatch):
    controller = AdmissionController(Settings(_env_file=None, durable_admission_enabled=True,
        user_requests_per_minute=100), session_factory=beta.factory)
    registry = ActiveTurnRegistry()
    monkeypatch.setattr(app.state, 'admission', controller)
    monkeypatch.setattr(app.state, 'active_turns', registry)
    locked, finish, rate_entered = Event(), Event(), Event()
    failures = []
    def hold_writer():
        try:
            with beta.factory() as db:
                db.connection().exec_driver_sql('BEGIN IMMEDIATE')
                locked.set()
                assert finish.wait(5), 'test writer was not released'
                db.rollback()
        except Exception as exc:
            failures.append(type(exc).__name__)
    with beta.client() as client:
        _, headers = sign_in(client)
        assert chat(client, 'async-http-stop', headers).status_code == 200
        turn_id = str(uuid4())
        turn = registry.start(ChatRequest(session_id='async-http-stop', message='Explain headroom.',
            client_turn_id=turn_id, steerable=True), beta.users['beta-a'])
        original_rate = controller.store.consume_rate
        def rate(owner):
            rate_entered.set()
            return original_rate(owner)
        monkeypatch.setattr(controller.store, 'consume_rate', rate)
        worker = Thread(target=hold_writer)
        worker.start()
        try:
            assert locked.wait(2)
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(client.get, '/api/v1/sessions', headers=headers)
                try:
                    assert rate_entered.wait(2)
                    assert client.get('/health').status_code == 200
                    assert not pending.done(), 'HTTP loop waited until the writer timed out'
                    stopped = client.post(f'/api/v1/chat/turns/{turn_id}/cancel', headers=headers,
                        json={'session_id': 'async-http-stop'})
                    assert stopped.status_code == 200 and stopped.json()['status'] == 'cancelled'
                    assert turn.state == 'cancelled' and not pending.done()
                finally:
                    finish.set()
                assert pending.result(5).status_code == 200
        finally:
            finish.set()
            worker.join(5)
        assert not worker.is_alive() and not failures


@pytest.mark.asyncio
async def test_native_drain_precedes_blocked_release_and_repeated_cancel_joins_both(gate, monkeypatch):
    controller = gate.controller()
    permit = acquire(gate, controller)
    generation_started, native_finish, cancel_started = asyncio.Event(), asyncio.Event(), asyncio.Event()
    native_done, release_started, release_finish = Event(), Event(), Event()
    original_release = controller.store.release
    def release(*args):
        assert native_done.is_set(), 'lease release started before native completion proof'
        release_started.set()
        assert release_finish.wait(5)
        return original_release(*args)
    monkeypatch.setattr(controller.store, 'release', release)
    class Provider:
        async def stream(self, *_):
            generation_started.set()
            yield 'Provisional'
            await native_finish.wait()
            native_done.set()
        async def cancel_generation(self):
            cancel_started.set()
            await native_finish.wait()
            return True
    async def run():
        async with permit:
            await reserve_generation_pass()
            async with aclosing(drained_provider_text(Provider(), None, 'synthetic')) as output:
                async for _ in output:
                    await asyncio.Event().wait()
    work = asyncio.create_task(run())
    try:
        await asyncio.wait_for(generation_started.wait(), 2)
        work.cancel()
        await asyncio.wait_for(cancel_started.wait(), 2)
        work.cancel()
        await asyncio.sleep(.01)
        assert not release_started.is_set() and not permit.released
        assert (await gate.controller().capacity_async())['available'] == 0
        native_finish.set()
        assert await asyncio.to_thread(release_started.wait, 2)
        await asyncio.sleep(.01)
        work.cancel()
        await asyncio.sleep(0)
        assert not work.done() and not permit.released
        assert (await gate.controller().capacity_async())['active'] == 1
        release_finish.set()
        with pytest.raises(asyncio.CancelledError):
            await work
        assert permit.released and (await gate.controller().capacity_async())['available'] == 1
    finally:
        native_finish.set()
        release_finish.set()
        if not work.done():
            await asyncio.gather(work, return_exceptions=True)


@pytest.mark.asyncio
async def test_quarantine_commit_finishes_before_any_release_attempt(gate, monkeypatch):
    controller = gate.controller()
    permit = acquire(gate, controller)
    entered, finish = Event(), Event()
    original = controller.store.quarantine
    release_calls = []
    def quarantine():
        entered.set()
        assert finish.wait(5)
        return original()
    monkeypatch.setattr(controller.store, 'quarantine', quarantine)
    monkeypatch.setattr(controller.store, 'release', lambda *_: release_calls.append('unsafe release'))
    async def run():
        async with permit:
            await reserve_generation_pass()
            raise ProviderDrainError('synthetic uncertain native work')
    work = asyncio.create_task(run())
    try:
        assert await asyncio.to_thread(entered.wait, 2)
        work.cancel()
        await asyncio.sleep(0)
        work.cancel()
        await asyncio.sleep(.01)
        assert not work.done() and not release_calls and not permit.released
        assert (await gate.controller().capacity_async())['active'] == 1
        finish.set()
        with pytest.raises(asyncio.CancelledError):
            await work
        state = await gate.controller().capacity_async()
        assert state['recovery_required'] and state['active'] == 1
        assert not release_calls and not permit.released
    finally:
        finish.set()
        if not work.done():
            await asyncio.gather(work, return_exceptions=True)


@pytest.mark.asyncio
async def test_cancel_during_quarantine_closes_timeout_before_followup_work(gate, monkeypatch):
    controller = gate.controller(expensive_request_timeout_seconds=.15)
    permit = acquire(gate, controller)
    entered, finish = Event(), Event()
    original = controller.store.quarantine
    def quarantine():
        entered.set()
        assert finish.wait(5)
        return original()
    monkeypatch.setattr(controller.store, 'quarantine', quarantine)
    async def run():
        try:
            async with permit:
                raise ProviderDrainError('synthetic uncertain native work')
        except asyncio.CancelledError:
            # Follow-up work is outside the expired/cancelled permit context.
            # A leftover timeout callback must not cancel it later.
            await asyncio.sleep(.2)
            return 'follow-up survived'
    work = asyncio.create_task(run())
    try:
        assert await asyncio.to_thread(entered.wait, 2)
        work.cancel()
        await asyncio.sleep(0)
        finish.set()
        assert await work == 'follow-up survived'
        assert (await gate.controller().capacity_async())['recovery_required']
        assert not permit.released
    finally:
        finish.set()
        if not work.done():
            await asyncio.gather(work, return_exceptions=True)

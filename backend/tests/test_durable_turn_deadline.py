"""One logical deadline across retry/restart; no native work or original data."""
import asyncio
from contextlib import aclosing
from datetime import timezone
import json
from threading import Event
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.config import Settings
from app.db.models import CopilotRequestLeaseModel as Lease, CopilotRateEventModel as Rate
from app.main import app
from app.services.admission import AdmissionController, RequestLimitError, WorkDeadlineExceeded, reserve_generation_pass
from app.services.durable_admission import LOGICAL_TURN_SECONDS
from app.services.generation_lifecycle import drained_provider_text
from test_durable_copilot_admission import gate, acquire, usage
from test_private_beta_auth import beta, chat, sign_in


def test_retry_and_restart_share_first_persisted_deadline_without_extra_charge(gate):
    first_controller = gate.controller(user_requests_per_minute=100)
    first = acquire(gate, first_controller)
    assert first_controller.store.remaining_time(first.lease_id, first.ownership_token) == 120
    assert first_controller.store.reserve_pass(first.lease_id, first.ownership_token) == 1
    first.release()
    with gate.factory() as db:
        created = db.get(Lease, first.lease_id).created_at
        assert created.replace(tzinfo=timezone.utc).timestamp() == gate.now[0]
    gate.now[0] += 80
    # A changed process timeout cannot extend the frozen logical window.
    restarted = gate.controller(user_requests_per_minute=100, expensive_request_timeout_seconds=600)
    retry = acquire(gate, restarted)
    assert retry.lease_id == first.lease_id
    assert restarted.store.remaining_time(retry.lease_id, retry.ownership_token) == 40
    retry.release()
    with gate.factory() as db:
        row = db.get(Lease, retry.lease_id)
        before = (row.created_at, row.ownership_token, row.admissions, row.attempts)
        rate_before = [(r.id, r.created_at) for r in db.scalars(select(Rate))]
        assert row.created_at == created
    gate.now[0] += 40  # Exact boundary, not only a later observation.
    with pytest.raises(WorkDeadlineExceeded):
        acquire(gate, gate.controller(user_requests_per_minute=100))
    with gate.factory() as db:
        row = db.get(Lease, retry.lease_id)
        assert (row.created_at, row.ownership_token, row.admissions, row.attempts) == before
        assert [(r.id, r.created_at) for r in db.scalars(select(Rate))] == rate_before
    assert usage(gate) == (1, 0, 500)
    assert restarted.capacity()['available'] == 1


@pytest.mark.parametrize('expected_previous', [None, 1])
def test_expiry_blocks_correction_steering_or_tail_pass_without_releasing_native_owner(gate, expected_previous):
    controller = gate.controller()
    permit = acquire(gate, controller)
    assert controller.store.reserve_pass(permit.lease_id, permit.ownership_token) == 1
    gate.now[0] += LOGICAL_TURN_SECONDS
    with pytest.raises(WorkDeadlineExceeded):
        controller.store.reserve_pass(permit.lease_id, permit.ownership_token,
                                      expected_previous=expected_previous)
    with gate.factory() as db:
        assert db.get(Lease, permit.lease_id).attempts == 1
    assert controller.capacity()['active'] == 1 and usage(gate) == (1, 2000, 0)
    with pytest.raises(RequestLimitError) as busy:
        acquire(gate, gate.controller(), gate.foreign, turn='another')
    assert busy.value.code == 'server_busy'
    # Expiry alone is never proof. Release only after the simulated native ACK.
    permit.release()
    assert usage(gate) == (1, 0, 500)


@pytest.mark.asyncio
async def test_expiry_before_context_entry_refunds_unused_reservation_without_starting_work(gate):
    controller = gate.controller()
    permit = acquire(gate, controller)
    gate.now[0] += LOGICAL_TURN_SECONDS
    generated = []
    with pytest.raises(WorkDeadlineExceeded):
        async with permit:
            generated.append(True)
    assert not generated
    assert controller.capacity()['available'] == 1
    assert usage(gate) == (1, 0, 0)


@pytest.mark.asyncio
async def test_short_remaining_retry_window_times_out_but_holds_capacity_until_native_ack(gate):
    first_controller = gate.controller()
    first = acquire(gate, first_controller)
    first_controller.store.reserve_pass(first.lease_id, first.ownership_token)
    first.release()
    gate.now[0] += 119.75
    controller = gate.controller(expensive_request_timeout_seconds=600)
    retry = acquire(gate, controller)
    entered, cancelled, acknowledged, finished = [asyncio.Event() for _ in range(4)]
    class Provider:
        async def stream(self, *_):
            entered.set()
            yield 'provisional synthetic text'
            await acknowledged.wait()
            finished.set()
        async def cancel_generation(self):
            cancelled.set()
            await acknowledged.wait()
            return True
    async def work():
        async with retry:
            assert retry._timeout.when() - asyncio.get_running_loop().time() <= .25
            assert await reserve_generation_pass() == 2
            async with aclosing(drained_provider_text(Provider(), None, 'synthetic task')) as stream:
                async for _ in stream:
                    pass
    task = asyncio.create_task(work())
    try:
        await asyncio.wait_for(entered.wait(), 1)
        await asyncio.wait_for(cancelled.wait(), 1)
        assert not task.done() and not finished.is_set()
        assert controller.capacity()['active'] == 1
        assert usage(gate) == (1, 1500, 500)
        acknowledged.set()
        with pytest.raises(WorkDeadlineExceeded):
            await asyncio.wait_for(task, 1)
    finally:
        acknowledged.set()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert finished.is_set()
    assert controller.capacity()['available'] == 1
    assert not controller.capacity()['recovery_required']
    assert usage(gate) == (1, 0, 1000)


@pytest.mark.asyncio
async def test_cancelled_deadline_read_joins_before_releasing_its_unused_slot(gate, monkeypatch):
    controller = gate.controller()
    permit = acquire(gate, controller)
    started, proceed = Event(), Event()
    actual = controller.store.remaining_time
    def blocked(*args):
        started.set()
        assert proceed.wait(2)
        return actual(*args)
    monkeypatch.setattr(controller.store, 'remaining_time', blocked)
    generated = []
    async def work():
        async with permit:
            generated.append(True)
    task = asyncio.create_task(work())
    try:
        assert await asyncio.to_thread(started.wait, 1)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and controller.capacity()['active'] == 1
        proceed.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 1)
    finally:
        proceed.set()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert not generated and controller.capacity()['available'] == 1
    assert usage(gate) == (1, 0, 0)


def test_backward_clock_before_creation_refuses_retry_and_preserves_accounting(gate):
    controller = gate.controller()
    permit = acquire(gate, controller)
    permit.release()
    gate.now[0] -= 1
    with pytest.raises(RequestLimitError) as failure:
        acquire(gate, gate.controller())
    assert failure.value.code == 'admission_unavailable'
    assert usage(gate) == (1, 0, 0)


@pytest.mark.parametrize('streaming', [False, True])
def test_accepted_replay_remains_available_after_logical_deadline(beta, monkeypatch, streaming):
    config = Settings(_env_file=None, durable_admission_enabled=True, user_requests_per_minute=100)
    controller = AdmissionController(config, session_factory=beta.factory)
    monkeypatch.setattr(app.state, 'admission', controller)
    now = [controller.store.clock()]
    controller.store.clock = lambda: now[0]
    with beta.client() as client:
        _, headers = sign_in(client)
        turn = str(uuid4())
        first = chat(client, 'durable-expired-replay', headers, stream=streaming, turn=turn)
        assert first.status_code == 200, first.text
        before = beta.repository.get_session_with_messages('durable-expired-replay')['messages']
        now[0] += LOGICAL_TURN_SECONDS + 1
        restarted = AdmissionController(config, session_factory=beta.factory)
        restarted.store.clock = lambda: now[0]
        monkeypatch.setattr(app.state, 'admission', restarted)
        replay = chat(client, 'durable-expired-replay', headers, stream=streaming, turn=turn)
        assert replay.status_code == 200, replay.text
        response = json.loads(replay.text.splitlines()[-1])['response'] if streaming else replay.json()
        assert response['performance']['idempotency_replay'] == 1
        assert beta.repository.get_session_with_messages('durable-expired-replay')['messages'] == before
        with beta.factory() as db:
            row = db.scalar(select(Lease))
            assert row.admissions == 1 and row.state == 'closed'


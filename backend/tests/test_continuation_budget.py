"""Durable continuation budget: real isolated storage, no model/original data."""
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from app.config import Settings
from app.db.models import Base, UserModel, CopilotRequestLeaseModel as Lease, CopilotUsageDayModel as Usage
from app.db.session import build_engine
from app.services.admission import RequestLimitError


from app.services import durable_admission as module
from app.services.admission import AdmissionController, AdmissionPermit, reserve_generation_pass


@pytest.fixture
def state(tmp_path):
    engine = build_engine('sqlite:///' + str(tmp_path / 'synthetic.db'))
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    with factory() as db, db.begin():
        db.add(UserModel(id='synthetic-owner', username='synthetic-account', password_hash='!no-login'))
    settings = Settings(_env_file=None, durable_admission_enabled=True, warm_model_on_start=False)
    def store():
        return module.DurableAdmissionStore(factory, settings, clock=lambda: 1793270000)
    value = store()
    lease, nonce = value.acquire('synthetic-owner', 'a' * 64, 'b' * 64)
    yield value, store, factory, lease, nonce
    engine.dispose()


def attempts(factory, lease):
    with factory() as db:
        return db.get(Lease, lease).attempts


def test_committed_ordinal_and_one_tail(state):
    store, _, factory, lease, nonce = state
    assert store.reserve_pass(lease, nonce) == 1
    assert attempts(factory, lease) == 1
    assert store.reserve_pass(lease, nonce, expected_previous=1) == 2
    with pytest.raises(RequestLimitError) as error:
        store.reserve_pass(lease, nonce, expected_previous=1)
    assert error.value.code == 'continuation_unavailable'
    assert attempts(factory, lease) == 2
    store.release(lease, nonce)
    with factory() as db:
        usage = db.scalar(select(Usage).where(Usage.scope == 'global'))
        assert (usage.requests, usage.reserved_output_tokens, usage.charged_output_tokens) == (1, 0, 1000)


def test_no_tail_without_initial_generation(state):
    store, _, factory, lease, nonce = state
    with pytest.raises(RequestLimitError) as error:
        store.reserve_pass(lease, nonce, expected_previous=1)
    assert error.value.code == 'continuation_unavailable'
    assert attempts(factory, lease) == 0


def test_second_correction_or_revision_cannot_get_a_tail(state):
    store, _, factory, lease, nonce = state
    assert store.reserve_pass(lease, nonce) == 1
    assert store.reserve_pass(lease, nonce) == 2
    with pytest.raises(RequestLimitError) as error:
        store.reserve_pass(lease, nonce, expected_previous=1)
    assert error.value.code == 'continuation_unavailable'
    assert attempts(factory, lease) == 2


def test_restart_and_retry_preserve_used_tail_and_ownership(state):
    store, restart, factory, lease, nonce = state
    assert store.reserve_pass(lease, nonce) == 1
    assert store.reserve_pass(lease, nonce, expected_previous=1) == 2
    store.release(lease, nonce)
    new = restart()
    same_lease, new_nonce = new.acquire('synthetic-owner', 'a' * 64, 'b' * 64)
    assert same_lease == lease and new_nonce != nonce
    with pytest.raises(RequestLimitError) as old_owner:
        new.reserve_pass(lease, nonce, expected_previous=1)
    assert old_owner.value.code == 'generation_recovery_required'
    assert new.reserve_pass(lease, new_nonce) == 3
    with pytest.raises(RequestLimitError) as tail:
        new.reserve_pass(lease, new_nonce, expected_previous=1)
    assert tail.value.code == 'continuation_unavailable'
    assert attempts(factory, lease) == 3


def test_two_store_instances_cannot_both_reserve_the_tail(state):
    first, restart, factory, lease, nonce = state
    assert first.reserve_pass(lease, nonce) == 1
    barrier = Barrier(2)
    def reserve(_):
        other = restart()
        barrier.wait()
        try:
            return other.reserve_pass(lease, nonce, expected_previous=1)
        except RequestLimitError as error:
            return error.code
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(reserve, range(2)))
    assert results.count(2) == 1 and results.count('continuation_unavailable') == 1
    assert attempts(factory, lease) == 2


def test_four_pass_budget_cannot_be_extended(state):
    store, _, factory, lease, nonce = state
    assert [store.reserve_pass(lease, nonce) for _ in range(4)] == [1, 2, 3, 4]
    with pytest.raises(RequestLimitError) as error:
        store.reserve_pass(lease, nonce)
    assert error.value.code == 'turn_budget_exhausted'
    assert attempts(factory, lease) == 4


@pytest.mark.parametrize('ordinal', [True, 0, 2, -1, '1'])
def test_tail_compare_value_cannot_be_reinterpreted(state, ordinal):
    store, _, factory, lease, nonce = state
    assert store.reserve_pass(lease, nonce) == 1
    with pytest.raises(ValueError):
        store.reserve_pass(lease, nonce, expected_previous=ordinal)
    assert attempts(factory, lease) == 1


@pytest.mark.asyncio
async def test_unowned_legacy_request_cannot_acquire_a_continuation():
    assert await reserve_generation_pass() is None
    with pytest.raises(RequestLimitError) as error:
        await reserve_generation_pass(expected_previous=1)
    assert error.value.code == 'continuation_unavailable'


@pytest.mark.asyncio
async def test_committed_ordinal_reaches_the_http_permit_context(state):
    store, _, factory, lease, nonce = state
    controller = AdmissionController(Settings(_env_file=None, durable_admission_enabled=True), session_factory=factory)
    controller.store = store
    async with AdmissionPermit(controller, 'synthetic-owner', lease, nonce):
        assert await reserve_generation_pass() == 1
        assert await reserve_generation_pass(expected_previous=1) == 2
        with pytest.raises(RequestLimitError) as error:
            await reserve_generation_pass(expected_previous=1)
        assert error.value.code == 'continuation_unavailable'
    with factory() as db:
        assert db.get(Lease, lease).state == 'closed'


@pytest.mark.asyncio
async def test_cancel_joins_tail_reservation_before_release_and_never_starts_generation(state, monkeypatch):
    import asyncio
    from threading import Event

    store, _, factory, lease, nonce = state
    assert store.reserve_pass(lease, nonce) == 1
    entered, proceed = Event(), Event()
    reserve = store.reserve_pass
    def delayed(*args, **kwargs):
        entered.set()
        assert proceed.wait(2)
        return reserve(*args, **kwargs)
    monkeypatch.setattr(store, 'reserve_pass', delayed)
    controller = AdmissionController(Settings(_env_file=None, durable_admission_enabled=True), session_factory=factory)
    controller.store = store
    generated = []
    async def work():
        async with AdmissionPermit(controller, 'synthetic-owner', lease, nonce):
            await reserve_generation_pass(expected_previous=1)
            generated.append(True)
    task = asyncio.create_task(work())
    try:
        assert await asyncio.to_thread(entered.wait, 1)
        task.cancel()
        await asyncio.sleep(0)
        with factory() as db:
            assert db.get(Lease, lease).state == 'active'
        proceed.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        proceed.set()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    assert not generated and attempts(factory, lease) == 2
    with factory() as db:
        assert db.get(Lease, lease).state == 'closed'
        usage = db.scalar(select(Usage).where(Usage.scope == 'global'))
        assert (usage.reserved_output_tokens, usage.charged_output_tokens) == (0, 1000)

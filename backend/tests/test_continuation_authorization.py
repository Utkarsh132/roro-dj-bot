"""Authorization changes during a silent native prefill must drain that owner."""
import asyncio

import pytest

from app.services.admission import reserve_generation_pass
from app.services.chat_orchestrator import authorized_extra_text
from app.services.exceptions import (
    AuthenticationError, AuthenticationVerificationUnavailableError,
    AudioAnalysisUnavailableError, SessionConflictError,
)
from test_durable_copilot_admission import gate, acquire, usage


@pytest.mark.asyncio
@pytest.mark.parametrize('failure_type', [AuthenticationError,
    AuthenticationVerificationUnavailableError, AudioAnalysisUnavailableError, SessionConflictError])
async def test_prefill_auth_monitor_preserves_error_and_holds_slot_until_ack(gate, failure_type):
    controller = gate.controller()
    permit = acquire(gate, controller)
    assert controller.store.reserve_pass(permit.lease_id, permit.ownership_token) == 1
    entered, cancelled, acknowledged, finished = [asyncio.Event() for _ in range(4)]
    class Provider:
        async def stream(self, *_):
            entered.set()
            await acknowledged.wait()
            finished.set()
            if False:
                yield 'No unauthorised tail text'
        async def cancel_generation(self):
            cancelled.set()
            await acknowledged.wait()
            return True
    checks = 0
    async def authorize():
        nonlocal checks
        checks += 1
        if checks > 1:
            raise failure_type('Synthetic changed authorization')
    async def work():
        async with permit:
            assert await reserve_generation_pass(expected_previous=1) == 2
            async for _ in authorized_extra_text(Provider(), None, 'synthetic task', authorize, interval=.01):
                pytest.fail('Tail text must remain unavailable after authorization changes')
    task = asyncio.create_task(work())
    try:
        await asyncio.wait_for(entered.wait(), 1)
        await asyncio.wait_for(cancelled.wait(), 1)
        assert not task.done() and not finished.is_set()
        assert controller.capacity()['active'] == 1 and usage(gate) == (1, 2000, 0)
        acknowledged.set()
        with pytest.raises(failure_type):
            await asyncio.wait_for(task, 1)
    finally:
        acknowledged.set()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert finished.is_set()
    assert controller.capacity()['available'] == 1 and usage(gate) == (1, 0, 1000)

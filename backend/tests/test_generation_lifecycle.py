import asyncio
from contextlib import aclosing
from threading import Event
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.schemas import ChatRequest
from app.services.generation_lifecycle import drained_provider_text, owned_thread, ProviderDrainError
import httpx


@pytest.mark.asyncio
async def test_cancel_keeps_provider_owned_until_terminal_even_when_cancelled_twice():
    started, finish, ended = asyncio.Event(), asyncio.Event(), asyncio.Event()
    visible = []
    class Provider:
        async def stream(self, *_):
            started.set()
            yield "obsolete"
            await finish.wait()
            yield "discarded"
            ended.set()
    async def consume():
        async with aclosing(drained_provider_text(Provider(), None, "private")) as output:
            async for text in output:
                visible.append(text)
    task = asyncio.create_task(consume())
    await started.wait()
    while not visible:
        await asyncio.sleep(0)
    task.cancel()
    await asyncio.sleep(0)
    task.cancel()
    await asyncio.sleep(0)
    assert not task.done() and not ended.is_set()
    finish.set()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, 1)
    assert ended.is_set() and visible == ["obsolete"]


@pytest.mark.asyncio
async def test_slow_consumer_has_bounded_backpressure_and_close_discards_remaining_chunks():
    produced = 0
    class Provider:
        async def stream(self, *_):
            nonlocal produced
            for _ in range(10000):
                produced += 1
                yield "x"
    output = drained_provider_text(Provider(), None, "private")
    assert await anext(output) == "x"
    for _ in range(20):
        await asyncio.sleep(0)
    assert produced <= 10
    await asyncio.wait_for(output.aclose(), 1)
    assert produced == 10000


@pytest.mark.asyncio
async def test_ambiguous_failure_during_drain_is_not_completion():
    finish = asyncio.Event()
    class Provider:
        async def stream(self, *_):
            yield "old"
            await finish.wait()
            raise RuntimeError("synthetic transport break")
    output = drained_provider_text(Provider(), None, "private")
    await anext(output)
    closing = asyncio.create_task(output.aclose())
    await asyncio.sleep(0)
    finish.set()
    with pytest.raises(ProviderDrainError):
        await closing


@pytest.mark.asyncio
@pytest.mark.parametrize("partial", [False, True])
async def test_transport_failure_without_terminal_never_proves_idle(partial):
    class Provider:
        async def stream(self, *_):
            if partial:
                yield "partial"
            raise httpx.ReadError("synthetic dropped connection")
    with pytest.raises(ProviderDrainError):
        _ = [chunk async for chunk in drained_provider_text(Provider(), None, "private")]


@pytest.mark.asyncio
async def test_definite_connect_failure_remains_a_recoverable_outage():
    class Provider:
        async def stream(self, *_):
            raise httpx.ConnectError("synthetic unreachable host")
            yield
    with pytest.raises(httpx.ConnectError):
        _ = [chunk async for chunk in drained_provider_text(Provider(), None, "private")]


@pytest.mark.asyncio
async def test_thread_save_is_not_abandoned_on_cancellation():
    started, finish, ended = Event(), Event(), Event()
    def operation():
        started.set()
        assert finish.wait(2)
        ended.set()
    task = asyncio.create_task(owned_thread(operation))
    await asyncio.to_thread(started.wait, 1)
    task.cancel()
    await asyncio.sleep(0)
    assert not task.done()
    finish.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert ended.is_set()


def test_instruction_contract_preserves_order_and_rejects_ambiguous_ids():
    instructions = [{"id": str(uuid4()), "text": text} for text in ["Start gently.", "Avoid vocals."]]
    request = ChatRequest(session_id="ordered", message="Plan a house set.", client_turn_id=uuid4(),
                          steerable=True, instructions=instructions)
    assert request.effective_message == "Plan a house set.\n\nAdditional instruction 1:\nStart gently.\n\nAdditional instruction 2:\nAvoid vocals."
    with pytest.raises(ValidationError):
        ChatRequest.model_validate({**request.model_dump(), "instructions": instructions * 2})


@pytest.mark.parametrize("changes", [
    {"client_turn_id": None}, {"steerable": False},
    {"instructions": [{"id": str(uuid4()), "text": " "}]},
    {"message": "x" * 8000},
])
def test_invalid_instruction_requests_are_rejected(changes):
    payload = dict(session_id="bounded", message="Plan a set", steerable=True,
                   client_turn_id=uuid4(), instructions=[{"id": str(uuid4()), "text": "More detail"}])
    with pytest.raises(ValidationError):
        ChatRequest.model_validate({**payload, **changes})

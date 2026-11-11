"""Deterministic instruction ordering/acceptance races, without model inference."""

import asyncio
import threading
from uuid import uuid4

import pytest

from app.schemas import ChatRequest
from app.services.active_turns import ActiveTurn, ActiveTurnRegistry, TurnSuperseded
from app.services.admission import RequestLimitError
from app.services.exceptions import SessionConflictError, SessionNotFoundError


def request(**overrides):
    return ChatRequest(session_id="steering-session", message="Plan a sixty-minute house set.",
                       client_turn_id=uuid4(), steerable=True, **overrides)


async def within(awaitable):
    return await asyncio.wait_for(awaitable, 3)


class ControlledWork:
    """Old provider cleanup cannot finish until the test releases its barrier."""

    def __init__(self, stage="generating", partial=False):
        self.stage = stage
        self.partial = partial
        self.started = [asyncio.Event() for _ in range(4)]
        self.releases = [asyncio.Event() for _ in range(4)]
        self.cancelled = asyncio.Event()
        self.drain = asyncio.Event()
        self.requests = []
        self.events = []
        self.history = []
        self.active = 0
        self.peak = 0
        self.reset = asyncio.Event()
        self.stage_visible = asyncio.Event()

    def factory(self, guard):
        work = self

        class Orchestrator:
            async def stream_chat(self, current):
                index = len(work.requests)
                work.requests.append(current)
                work.active += 1
                work.peak = max(work.peak, work.active)
                work.started[index].set()
                try:
                    yield {"type": "status", "stage": work.stage}
                    if work.partial and index == 0:
                        yield {"type": "delta", "text": "Outdated draft"}
                    await work.releases[index].wait()
                    response = {"reply": f"Accepted revision {len(current.instructions)}",
                                "original_request": current.message,
                                "instructions": [i.model_dump(mode="json") for i in current.instructions]}

                    def save():
                        with guard(response):
                            work.history.append((current.effective_message, response["reply"]))

                    await asyncio.to_thread(save)
                    yield {"type": "delta", "text": response["reply"]}
                    yield {"type": "done", "response": response}
                except asyncio.CancelledError:
                    work.cancelled.set()
                    # Model adapter remains alive while logically cancelled;
                    # the coordinator must await this confirmed drain barrier.
                    drain = asyncio.create_task(work.drain.wait())
                    while not drain.done():
                        try:
                            await asyncio.shield(drain)
                        except asyncio.CancelledError:
                            continue
                    raise
                finally:
                    work.active -= 1

        return Orchestrator()

    async def collect(self, turn):
        async for event in turn.run(self.factory):
            self.events.append(event)
            if event["type"] == "reset":
                self.reset.set()
            if event["type"] == "status" and event["stage"] == self.stage:
                self.stage_visible.set()


@pytest.mark.asyncio
@pytest.mark.parametrize("stage,partial", [("preparing", False), ("generating", False),
                                            ("generating", True), ("validating", False),
                                            ("correcting", False)])
async def test_update_replaces_candidate_only_after_old_work_has_stopped(stage, partial):
    turn = ActiveTurn(request(), "owner")
    work = ControlledWork(stage, partial)
    task = asyncio.create_task(work.collect(turn))
    await within(work.started[0].wait())
    await within(work.stage_visible.wait())
    update = await asyncio.to_thread(turn.add_instruction, uuid4(), "Start gently and avoid vocals.", 0)
    assert update["status"] == "updating"
    await within(work.reset.wait())
    await within(work.cancelled.wait())
    assert work.active == 1 and not work.started[1].is_set()
    assert not work.history
    assert any(e.get("stage") == "draining" for e in work.events)
    work.drain.set()
    await within(work.started[1].wait())
    assert work.peak == 1
    assert [i.text for i in work.requests[1].instructions] == ["Start gently and avoid vocals."]
    work.releases[1].set()
    await within(task)
    assert len(work.history) == 1
    assert "Plan a sixty-minute house set." in work.history[0][0]
    assert "Additional instruction 1:\nStart gently and avoid vocals." in work.history[0][0]
    assert work.history[0][1] == "Accepted revision 1"
    after_reset = work.events[next(i for i, e in enumerate(work.events) if e["type"] == "reset") + 1:]
    assert all(e.get("text") != "Outdated draft" for e in after_reset)
    assert turn.state == "completed" and work.active == 0


@pytest.mark.asyncio
async def test_rapid_updates_coalesce_in_order_and_duplicates_do_not_restart_again():
    turn = ActiveTurn(request(), "owner")
    work = ControlledWork(partial=True)
    task = asyncio.create_task(work.collect(turn))
    await within(work.started[0].wait())
    ids = [uuid4() for _ in range(3)]
    first = await asyncio.to_thread(turn.add_instruction, ids[0], "Start gently.", 0)
    await within(work.cancelled.wait())
    assert await asyncio.to_thread(turn.add_instruction, ids[0], "Start gently.", 0) == first
    second = await asyncio.to_thread(turn.add_instruction, ids[1], "Avoid vocals.", 1)
    third = await asyncio.to_thread(turn.add_instruction, ids[2], "Keep the final ten minutes energetic.", 2)
    assert [i["text"] for i in third["instructions"]] == ["Start gently.", "Avoid vocals.", "Keep the final ten minutes energetic."]
    assert (first["revision"], second["revision"], third["revision"]) == (1, 2, 3)
    work.drain.set()
    await within(work.started[1].wait())
    work.releases[1].set()
    await within(task)
    assert len(work.requests) == 2 and work.peak == 1
    assert len(work.history) == 1
    assert work.history[0][0].index("Start gently.") < work.history[0][0].index("Avoid vocals.") < work.history[0][0].index("Keep the final")


@pytest.mark.asyncio
async def test_instructions_sent_before_stream_handshake_are_in_first_candidate():
    turn = ActiveTurn(request(), "owner")
    turn.add_instruction(uuid4(), "Do not include vocals.", 0)
    work = ControlledWork()
    task = asyncio.create_task(work.collect(turn))
    await within(work.started[0].wait())
    assert work.events[0]["type"] == "turn" and work.events[0]["revision"] == 1
    assert work.requests[0].instructions[0].text == "Do not include vocals."
    work.releases[0].set()
    await within(task)
    assert len(work.requests) == 1


def test_instruction_conflicts_and_limits_are_explicit_and_do_not_mutate_ledger():
    turn = ActiveTurn(request(), "owner")
    key = uuid4()
    turn.add_instruction(key, "Avoid vocals.", 0)
    for args, code in [((key, "Use vocals.", 0), "instruction_conflict"),
                       ((uuid4(), "Start gently.", 0), "instruction_sequence"),
                       ((uuid4(), " ", 1), "invalid_instruction"),
                       ((uuid4(), "x" * 8000, 1), "instruction_limit")]:
        with pytest.raises(RequestLimitError) as error:
            turn.add_instruction(*args)
        assert error.value.code == code
    assert turn.snapshot()[0] == 1
    for i in range(1, 16):
        turn.add_instruction(uuid4(), str(i), i)
    with pytest.raises(RequestLimitError, match="16 updates"):
        turn.add_instruction(uuid4(), "overflow", 16)


def test_new_instruction_wins_before_save_and_guard_never_commits_old_candidate():
    turn = ActiveTurn(request(), "owner")
    turn.add_instruction(uuid4(), "Avoid vocals.", 0)
    committed = []
    with pytest.raises(TurnSuperseded):
        with turn.guard_for_revision(0)({"reply": "stale"}):
            committed.append(True)
    assert not committed
    with turn.guard_for_revision(1)({"reply": "updated"}):
        committed.append(True)
    assert committed == [True]


@pytest.mark.asyncio
async def test_save_wins_race_and_late_instruction_is_honestly_a_followup():
    turn = ActiveTurn(request(), "owner")
    entered = threading.Event()
    release = threading.Event()
    attempting = threading.Event()
    response = {"reply": "Already committed", "instructions": []}

    def commit():
        with turn.guard_for_revision(0)(response):
            entered.set()
            assert release.wait(2)

    def update():
        attempting.set()
        return turn.add_instruction(uuid4(), "Avoid vocals.", 0)

    committing = asyncio.create_task(asyncio.to_thread(commit))
    await within(asyncio.to_thread(entered.wait, 2))
    updating = asyncio.create_task(asyncio.to_thread(update))
    await within(asyncio.to_thread(attempting.wait, 2))
    assert not updating.done()
    release.set()
    await within(committing)
    result = await within(updating)
    assert result["status"] == "completed" and result["response"] == response
    assert result["instructions"] == [] and result["revision"] == 0


def test_failed_commit_does_not_mark_accepted_or_lose_updates():
    turn = ActiveTurn(request(), "owner")
    with pytest.raises(OSError):
        with turn.guard_for_revision(0)({"reply": "not saved"}):
            raise OSError("synthetic storage failure")
    assert turn.state == "active"
    assert turn.add_instruction(uuid4(), "Avoid vocals.", 0)["status"] == "updating"


@pytest.mark.asyncio
async def test_stop_during_update_cancels_pending_replacement_without_saving():
    turn = ActiveTurn(request(), "owner")
    work = ControlledWork()
    task = asyncio.create_task(work.collect(turn))
    await within(work.started[0].wait())
    turn.add_instruction(uuid4(), "Avoid vocals.", 0)
    await within(work.cancelled.wait())
    assert await asyncio.to_thread(turn.cancel) == turn.cancel()
    work.drain.set()
    await within(task)
    assert turn.state == "cancelled" and work.active == 0
    assert len(work.requests) == 1 and not work.history
    with pytest.raises(RequestLimitError) as error:
        turn.add_instruction(uuid4(), "Use a new genre.", 1)
    assert error.value.code == "turn_not_active"


@pytest.mark.asyncio
async def test_disconnect_during_update_waits_for_cleanup_and_never_restarts():
    turn = ActiveTurn(request(), "owner")
    work = ControlledWork()
    task = asyncio.create_task(work.collect(turn))
    await within(work.started[0].wait())
    turn.add_instruction(uuid4(), "Avoid vocals.", 0)
    await within(work.cancelled.wait())
    task.cancel()
    # Cancellation cannot prematurely advertise free model capacity.
    await asyncio.sleep(0)
    assert not task.done() and work.active == 1
    work.drain.set()
    with pytest.raises(asyncio.CancelledError):
        await within(task)
    assert len(work.requests) == 1 and work.active == 0 and not work.history
    assert turn.state == "cancelled"


@pytest.mark.asyncio
async def test_repeated_disconnect_does_not_skip_final_cleanup():
    turn = ActiveTurn(request(), "owner")
    work = ControlledWork()
    task = asyncio.create_task(work.collect(turn))
    await within(work.started[0].wait())
    task.cancel()
    await within(work.cancelled.wait())
    task.cancel()
    await asyncio.sleep(0)
    task.cancel()
    await asyncio.sleep(0)
    assert not task.done() and work.active == 1 and turn.running
    work.drain.set()
    with pytest.raises(asyncio.CancelledError):
        await within(task)
    assert work.active == 0 and not turn.running and turn.state == "cancelled"


@pytest.mark.asyncio
async def test_ambiguous_old_provider_failure_prevents_replacement():
    turn = ActiveTurn(request(), "owner")
    began = asyncio.Event()
    drain_failed = asyncio.Event()
    calls = []

    def factory(guard):
        class Orchestrator:
            async def stream_chat(self, current):
                calls.append(current)
                began.set()
                try:
                    await asyncio.Future()
                except asyncio.CancelledError:
                    await drain_failed.wait()
                    raise RuntimeError("ambiguous upstream failure")
                yield {"type": "done", "response": {}}
        return Orchestrator()

    async def collect():
        return [e async for e in turn.run(factory)]

    task = asyncio.create_task(collect())
    await within(began.wait())
    turn.add_instruction(uuid4(), "Avoid vocals.", 0)
    drain_failed.set()
    with pytest.raises(RuntimeError, match="ambiguous"):
        await within(task)
    assert len(calls) == 1 and not turn.running
    assert turn.snapshot()[2]["instructions"][0]["text"] == "Avoid vocals."


@pytest.mark.asyncio
async def test_completed_turn_replays_without_generation_and_returns_original_ledger():
    turn = ActiveTurn(request(), "owner")
    instruction = uuid4()
    turn.add_instruction(instruction, "Avoid vocals.", 0)
    response = {"reply": "Verified final answer", "instructions": turn.snapshot()[2]["instructions"]}
    with turn.guard_for_revision(1)(response):
        pass
    events = [event async for event in turn.run(lambda guard: pytest.fail("Replay must not generate"))]
    assert [e["type"] for e in events] == ["turn", "delta", "done"]
    duplicate = turn.add_instruction(instruction, "Avoid vocals.", 0)
    assert duplicate["status"] == "completed" and duplicate["response"] == response


def test_replay_hydrates_durable_ledger_and_retry_cannot_drop_acknowledged_updates():
    registry = ActiveTurnRegistry()
    initial = request()
    turn = registry.start(initial, "owner")
    instruction_id = uuid4()
    ledger = turn.add_instruction(instruction_id, "Avoid vocals.", 0)["instructions"]
    turn.cancel()
    with pytest.raises(RequestLimitError) as error:
        registry.start(initial, "owner")
    assert error.value.code == "instruction_sequence"
    retried = registry.start(ChatRequest.model_validate({**initial.model_dump(), "instructions": ledger}), "owner")
    assert retried is not turn and retried.snapshot()[2]["instructions"] == ledger
    response = {"reply": "Durable answer", "instructions": ledger}
    empty = ActiveTurn(initial, "owner")
    empty.accept_replay(response)
    assert empty.snapshot()[0] == 1 and empty.snapshot()[2]["instructions"] == ledger
    assert empty.add_instruction(uuid4(), "New instruction", 0)["status"] == "completed"


def test_registry_owner_session_isolation_request_conflict_capacity_and_ttl():
    now = [0.0]
    registry = ActiveTurnRegistry(max_entries=1, terminal_ttl_seconds=10, clock=lambda: now[0])
    initial = request()
    turn = registry.start(initial, "owner")
    assert registry.lookup(initial.client_turn_id, "owner", initial.session_id) is turn
    for owner, session, key in [("foreign", initial.session_id, initial.client_turn_id),
                                ("owner", "different-session", initial.client_turn_id),
                                ("owner", initial.session_id, uuid4()), ("owner", initial.session_id, "not-a-uuid")]:
        with pytest.raises(SessionNotFoundError, match="Session not found"):
            registry.lookup(key, owner, session)
    with pytest.raises(SessionConflictError):
        registry.start(initial.model_copy(update={"message": "A different request"}), "owner")
    with pytest.raises(RequestLimitError) as error:
        registry.start(request(), "owner")
    assert error.value.code == "turn_capacity"
    turn.cancel()
    turn.running = True
    now[0] = 11
    # Cancelled-but-draining work must not be evicted/admitted as a replacement.
    with pytest.raises(RequestLimitError):
        registry.start(request(), "owner")
    turn.running = False
    replacement = registry.start(request(), "owner")
    assert replacement is not turn


@pytest.mark.asyncio
async def test_duplicate_live_stream_cannot_claim_same_turn():
    registry = ActiveTurnRegistry()
    initial = request()
    turn = registry.start(initial, "owner")
    work = ControlledWork()
    task = asyncio.create_task(work.collect(turn))
    await within(work.started[0].wait())
    with pytest.raises(RequestLimitError) as error:
        registry.start(initial, "owner")
    assert error.value.code == "active_turn_exists"
    with pytest.raises(RequestLimitError):
        async for _ in turn.run(work.factory):
            pass
    turn.cancel()
    work.drain.set()
    await within(task)
    assert work.peak == 1


@pytest.mark.asyncio
async def test_saturated_output_queue_closes_and_drains_child_before_replacement():
    turn = ActiveTurn(request(), "owner")
    paused = asyncio.Event()
    resume = asyncio.Event()
    saturated = asyncio.Event()
    closing = asyncio.Event()
    drained = asyncio.Event()
    replacement = asyncio.Event()
    calls = []
    active = 0
    peak = 0

    def factory(guard):
        class Orchestrator:
            async def stream_chat(self, current):
                nonlocal active, peak
                index = len(calls)
                calls.append(current)
                active += 1
                peak = max(peak, active)
                try:
                    if index == 0:
                        yield {"type": "status", "stage": "generating"}
                        for i in range(100):
                            if i == 17:
                                saturated.set()
                            yield {"type": "delta", "text": f"obsolete-{i}"}
                    else:
                        replacement.set()
                        response = {"reply": "Accepted update"}
                        with guard(response):
                            pass
                        yield {"type": "done", "response": response}
                finally:
                    if index == 0:
                        closing.set()
                        await drained.wait()
                    active -= 1
        return Orchestrator()

    async def collect():
        first_delta = True
        async for event in turn.run(factory):
            if event["type"] == "delta" and first_delta:
                first_delta = False
                paused.set()
                await resume.wait()

    task = asyncio.create_task(collect())
    await within(paused.wait())
    await within(saturated.wait())
    turn.add_instruction(uuid4(), "Avoid vocals.", 0)
    resume.set()
    await within(closing.wait())
    assert active == 1 and not replacement.is_set()
    drained.set()
    await within(task)
    assert replacement.is_set() and peak == 1 and active == 0


@pytest.mark.asyncio
async def test_registry_never_publishes_accepted_replay_as_mutable_active_turn(monkeypatch):
    registry = ActiveTurnRegistry()
    initial = request()
    response = {"reply": "Already accepted", "instructions": []}
    entered = threading.Event()
    release = threading.Event()
    attempting = threading.Event()
    hydrate = ActiveTurn.accept_replay

    def delayed_hydrate(self, accepted):
        entered.set()
        assert release.wait(2)
        hydrate(self, accepted)

    def lookup():
        attempting.set()
        return registry.lookup(initial.client_turn_id, "owner", initial.session_id)

    monkeypatch.setattr(ActiveTurn, "accept_replay", delayed_hydrate)
    starting = asyncio.create_task(asyncio.to_thread(registry.start, initial, "owner", response))
    assert await within(asyncio.to_thread(entered.wait, 2))
    looking = asyncio.create_task(asyncio.to_thread(lookup))
    assert await within(asyncio.to_thread(attempting.wait, 2))
    assert not looking.done()
    release.set()
    turn = await within(starting)
    assert await within(looking) is turn
    update = turn.add_instruction(uuid4(), "A late instruction", 0)
    assert update["status"] == "completed" and update["instructions"] == []

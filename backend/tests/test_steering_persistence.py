"""Steering with the real SQL transaction and real validation/correction loop.

All accounts and files live in pytest's isolated temporary SQLite database.
No HTTP/model/payment/email service is used.
"""

import asyncio
from contextlib import contextmanager
from datetime import timedelta
import threading
from uuid import uuid4

import pytest
from sqlalchemy import event, func, select

from app.config import Settings
from app.db.models import AcceptedChatTurnModel, AuthSessionModel, ChatMessageModel, utc_now
from app.repositories.session_repository import SessionRepository
from app.schemas import ChatRequest, ChatResponse
from app.services.active_turns import ActiveTurn, TurnSuperseded
from app.services.chat_orchestrator import ChatOrchestrator, request_fingerprint
from app.services.exceptions import AuthenticationError
from app.services.generation_lifecycle import owned_thread


async def within(awaitable):
    return await asyncio.wait_for(awaitable, 5)


def initial_request(message="Explain contrast between adjacent sections in an instrumental arrangement."):
    return ChatRequest(session_id="sql-steering-session", message=message,
                       client_turn_id=uuid4(), steerable=True, web=False)


def arguments(repository, request, reply="A verified final answer."):
    runtime, version = repository.load_runtime(request.session_id, request.role)
    response = ChatResponse(session_id=request.session_id, role=request.role, profile=runtime.profile,
        reply=reply, provider="synthetic", suggested_actions=[], original_request=request.message,
        instructions=request.instructions).model_dump(mode="json")
    return (request.session_id, runtime, request.effective_message, reply, version), {
        "client_turn_id": str(request.client_turn_id), "request_fingerprint": request_fingerprint(request),
        "response_data": response}, response


def counts(repository):
    with repository.session_factory() as db:
        return (db.scalar(select(func.count()).select_from(ChatMessageModel)),
                db.scalar(select(func.count()).select_from(AcceptedChatTurnModel)))


def gate_next_commit(repository):
    """Hold the real DBAPI commit, after SQL/flush but before durability."""
    engine = repository.session_factory.kw["bind"]
    entered, release = threading.Event(), threading.Event()
    armed = [True]

    def before_commit(connection):
        if armed[0]:
            armed[0] = False
            entered.set()
            assert release.wait(4), "test failed to release SQL commit"

    event.listen(engine, "commit", before_commit)
    return engine, before_commit, entered, release


@pytest.mark.asyncio
async def test_new_instruction_fences_already_launched_save_thread_before_transaction(isolated_api_storage):
    repository = isolated_api_storage
    request = initial_request()
    turn = ActiveTurn(request, repository.auth.user_id)
    args, kwargs, _ = arguments(repository, request, "Obsolete candidate")
    queued, release = threading.Event(), threading.Event()

    @contextmanager
    def delayed_guard(response):
        queued.set()
        assert release.wait(4)
        with turn.guard_for_revision(0)(response):
            yield

    saving = asyncio.create_task(asyncio.to_thread(repository.save_turn, *args,
        **kwargs, acceptance_guard=delayed_guard))
    try:
        assert await within(asyncio.to_thread(queued.wait, 4))
        update = await asyncio.to_thread(turn.add_instruction, uuid4(), "Use one concrete example.", 0)
        assert update["revision"] == 1
        release.set()
        with pytest.raises(TurnSuperseded):
            await within(saving)
        assert counts(repository) == (0, 0)
        assert repository.get_session_with_messages(request.session_id)["version"] == 0
        # The unchanged real runtime version can now accept the latest ledger.
        revised = turn.snapshot()[1]
        final_args, final_kwargs, response = arguments(repository, revised, "Accepted concrete example.")
        await asyncio.to_thread(repository.save_turn, *final_args, **final_kwargs,
                                acceptance_guard=turn.guard_for_revision(1))
        restored = repository.get_session_with_messages(request.session_id)
        assert counts(repository) == (2, 1) and restored["version"] == 1
        assert restored["messages"][0]["content"] == revised.effective_message
        assert restored["messages"][1]["content"] == response["reply"]
        assert "Obsolete candidate" not in str(restored)
        assert repository.find_accepted_turn(request.session_id, str(request.client_turn_id))["instructions"] == update["instructions"]
    finally:
        release.set()
        if not saving.done():
            await asyncio.gather(saving, return_exceptions=True)


@pytest.mark.asyncio
async def test_real_commit_is_inside_acceptance_lock_and_late_update_is_completed(isolated_api_storage):
    repository = isolated_api_storage
    request = initial_request()
    turn = ActiveTurn(request, repository.auth.user_id)
    args, kwargs, response = arguments(repository, request)
    engine, callback, entered, release = gate_next_commit(repository)
    attempting = threading.Event()

    def update():
        attempting.set()
        return turn.add_instruction(uuid4(), "Avoid all vocals.", 0)

    saving = asyncio.create_task(asyncio.to_thread(repository.save_turn, *args, **kwargs,
                                                  acceptance_guard=turn.guard_for_revision(0)))
    updating = None
    try:
        assert await within(asyncio.to_thread(entered.wait, 4))
        updating = asyncio.create_task(asyncio.to_thread(update))
        assert await within(asyncio.to_thread(attempting.wait, 4))
        assert not updating.done(), "an update acknowledged before the commit lock released"
        release.set()
        await within(saving)
        result = await within(updating)
        assert result["status"] == "completed" and result["response"] == response
        assert result["instructions"] == [] and counts(repository) == (2, 1)
        assert repository.get_session_with_messages(request.session_id)["messages"][0]["content"] == request.message
    finally:
        release.set()
        await asyncio.gather(saving, *([updating] if updating else []), return_exceptions=True)
        event.remove(engine, "commit", callback)


@pytest.mark.asyncio
async def test_cancelled_coroutine_waits_for_real_commit_before_releasing_ownership(isolated_api_storage):
    repository = isolated_api_storage
    request = initial_request()
    turn = ActiveTurn(request, repository.auth.user_id)
    args, kwargs, response = arguments(repository, request)
    engine, callback, entered, release = gate_next_commit(repository)
    saving = asyncio.create_task(owned_thread(repository.save_turn, *args, **kwargs,
                                             acceptance_guard=turn.guard_for_revision(0)))
    stopping = None
    try:
        assert await within(asyncio.to_thread(entered.wait, 4))
        saving.cancel()
        await asyncio.sleep(0)
        assert not saving.done(), "cancellation abandoned a still-running commit thread"
        stopping = asyncio.create_task(asyncio.to_thread(turn.cancel))
        await asyncio.sleep(0)
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await within(saving)
        result = await within(stopping)
        assert result["status"] == "completed" and result["response"] == response
        assert counts(repository) == (2, 1) and turn.state == "completed"
    finally:
        release.set()
        await asyncio.gather(saving, *([stopping] if stopping else []), return_exceptions=True)
        event.remove(engine, "commit", callback)


@pytest.mark.asyncio
async def test_update_during_actual_correction_discards_both_old_attempts_and_saves_complete_history(isolated_api_storage, monkeypatch):
    import app.services.chat_orchestrator as module
    repository = isolated_api_storage
    request = initial_request("Give exactly two original song titles, each exactly two words. Titles only.")
    turn = ActiveTurn(request, repository.auth.user_id)
    correcting, correction_visible, release_correction, draining = (asyncio.Event() for _ in range(4))
    prompts, stages, events = [], [], []
    active = 0
    peak = 0

    class Provider:
        name = "controlled-correction"

        async def stream(self, session, message):
            nonlocal active, peak
            index = len(prompts)
            prompts.append(message)
            active += 1
            peak = max(peak, active)
            try:
                if index == 0:
                    yield "Only One"  # Real title-count validator forces correction.
                elif index == 1:
                    correcting.set()
                    await release_correction.wait()
                    yield "Amber River\nQuiet Harbor"
                elif index == 2:
                    yield "Silver Lantern\nQuiet Harbor"
                else:
                    pytest.fail("unexpected extra generation")
            finally:
                active -= 1

    monkeypatch.setattr(module, "get_provider", lambda _: Provider())

    async def collect():
        async for item in turn.run(lambda guard: ChatOrchestrator(Settings(), repository,
                                                                  acceptance_guard=guard, drain_provider=True)):
            events.append(item)
            if item["type"] == "status":
                stages.append(item["stage"])
                if item["stage"] == "draining":
                    draining.set()
                if item["stage"] == "correcting":
                    correction_visible.set()

    task = asyncio.create_task(collect())
    try:
        await within(correcting.wait())
        await within(correction_visible.wait())
        update = await asyncio.to_thread(turn.add_instruction, uuid4(), 'Exclude the word "amber". Keep the same two-title format.', 0)
        await within(draining.wait())
        assert len(prompts) == 2 and active == 1 and counts(repository) == (0, 0)
        release_correction.set()
        await within(task)
        assert peak == 1 and active == 0 and len(prompts) == 3
        assert "correcting" in stages and "validating" in stages and "updating" in stages
        assert 'Exclude the word "amber".' in prompts[2] and request.message in prompts[2]
        saved = repository.get_session_with_messages(request.session_id)
        assert counts(repository) == (2, 1) and saved["version"] == 1
        assert saved["messages"][0]["content"] == turn.snapshot()[1].effective_message
        assert saved["messages"][1]["content"] == "Silver Lantern\nQuiet Harbor"
        assert "Only One" not in str(saved) and "Amber River" not in str(saved)
        accepted = repository.find_accepted_turn(request.session_id, str(request.client_turn_id))
        assert accepted["instructions"] == update["instructions"] and accepted["quality"]["retry_count"] == 0
        assert "excluded" in accepted["quality"]["rule_ids"]
        assert [e["text"] for e in events if e["type"] == "delta"] == [accepted["reply"]]
    finally:
        release_correction.set()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
@pytest.mark.parametrize("credential_change", ["revoked", "expired"])
async def test_authentication_changes_during_actual_generation_cannot_save(isolated_api_storage, monkeypatch, credential_change):
    import app.services.chat_orchestrator as module
    repository = isolated_api_storage
    admin = SessionRepository(repository.session_factory)
    request = initial_request()
    turn = ActiveTurn(request, repository.auth.user_id)
    generating, release = asyncio.Event(), asyncio.Event()
    events, calls = [], []

    class Provider:
        name = "controlled-auth"

        async def stream(self, session, message):
            calls.append(message)
            generating.set()
            yield "A provisional explanation. "
            await release.wait()
            yield "The completed explanation."

    monkeypatch.setattr(module, "get_provider", lambda _: Provider())

    async def collect():
        async for item in turn.run(lambda guard: ChatOrchestrator(Settings(), repository,
                                                                  acceptance_guard=guard, drain_provider=True)):
            events.append(item)

    task = asyncio.create_task(collect())
    try:
        await within(generating.wait())
        with repository.session_factory() as db, db.begin():
            credential = db.get(AuthSessionModel, repository.auth.token_hash)
            if credential_change == "revoked":
                credential.revoked_at = utc_now()
            else:
                credential.expires_at = utc_now() - timedelta(seconds=1)
        release.set()
        with pytest.raises(AuthenticationError):
            await within(task)
        assert len(calls) == 1 and counts(repository) == (0, 0)
        saved = admin.get_session_with_messages(request.session_id)
        assert saved["version"] == 0 and saved["messages"] == []
        assert not any(e["type"] == "done" for e in events)
        assert turn.state == "cancelled" and not turn.running
    finally:
        release.set()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)

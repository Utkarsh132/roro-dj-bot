"""Ordered, process-local steering for the single-worker private beta.

This registry is deliberately not a distributed queue. A turn owns one stream
consumer, one candidate at a time, and a short-lived instruction ledger. Only
the accepted ledger/answer is durable. Clients retain their ledger for retries.
The acceptance lock must surround the repository transaction *and its commit*.
"""

from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import threading
import time
from contextlib import aclosing, contextmanager
from uuid import UUID

from app.schemas import ChatRequest
from app.services.admission import RequestLimitError
from app.services.exceptions import SessionConflictError, SessionNotFoundError


class TurnSuperseded(Exception):
    """A draft lost the acceptance race to steering or cancellation."""


class RevisionGuard:
    """Fence both new compute and final commit against an obsolete revision."""
    def __init__(self, turn, revision):
        self.turn, self.revision = turn, revision

    def check_current(self):
        # Immutable tuple read, matching the stream pump's nonblocking check.
        # The final repository commit still uses the lock-backed guard below.
        if self.turn._view != (self.revision, "active"):
            raise TurnSuperseded()

    def __call__(self, response_data):
        return self.turn.acceptance_guard(self.revision, response_data)


def _conflict(code, message):
    return RequestLimitError(409, code, message)


def _instruction_values(request):
    return [item.model_dump(mode="json") if hasattr(item, "model_dump") else dict(item)
            for item in getattr(request, "instructions", [])]


def _identity(request):
    data = request.model_dump(mode="json", exclude={"instructions", "steerable"})
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":")).encode()).hexdigest()


async def settle(task):
    """Await actual cleanup despite repeated cancellation, then propagate it.

The provider adapter owns its drain barrier. A cancelled consumer must await
that barrier before releasing admission or beginning another candidate.
"""
    initial_cancellations = asyncio.current_task().cancelling()
    interrupted = None
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError as exc:
            if asyncio.current_task().cancelling() > initial_cancellations:
                interrupted = exc
        except BaseException:
            break
    # Retrieve failures even after cancellation: an ambiguous upstream drain
    # must reach the caller's fail-closed recovery path, never start a retry.
    if not task.cancelled():
        task.result()
    if interrupted is not None:
        raise interrupted


class ActiveTurn:
    def __init__(self, request: ChatRequest, owner_id: str, clock=time.monotonic):
        if request.client_turn_id is None or not owner_id:
            raise ValueError("Steering requires an authenticated owner and turn ID")
        self.request = request.model_copy(deep=True)
        self.owner_id = owner_id
        self.turn_id = str(request.client_turn_id)
        self.session_id = request.session_id
        self.identity = _identity(request)
        self.clock = clock
        self._lock = threading.RLock()
        self._instructions = _instruction_values(request)
        if len({str(item["id"]) for item in self._instructions}) != len(self._instructions):
            raise _conflict("instruction_conflict", "Instruction IDs must be unique.")
        self._check_bounds(self._instructions)
        self._revision = len(self._instructions)
        # Atomic tuple reads avoid blocking the event loop on a transaction
        # holding _lock in a worker thread. Mutations always hold _lock.
        self._view = (self._revision, "active")
        self._response = None
        self._loop = None
        self._wake = None
        self.running = False
        self.finished_at = None

    def _check_bounds(self, instructions):
        if len(instructions) > 16 or len(self.request.message) + sum(len(i["text"]) for i in instructions) > 8000:
            raise RequestLimitError(422, "instruction_limit", "Keep the original request and updates within 8,000 characters and 16 updates.")

    @property
    def state(self):
        return self._view[1]

    def _notify(self):
        if self._loop is not None and self._wake is not None and not self._loop.is_closed():
            self._loop.call_soon_threadsafe(self._wake.set)

    def _result(self, status=None):
        result = {"status": status or ("updating" if self.state == "active" else self.state),
                  "revision": self._revision, "instructions": copy.deepcopy(self._instructions)}
        if self._response is not None:
            result["response"] = copy.deepcopy(self._response)
        return result

    def snapshot(self):
        with self._lock:
            data = self.request.model_dump(mode="json")
            data["instructions"] = copy.deepcopy(self._instructions)
            return self._revision, ChatRequest.model_validate(data), self._result()

    def add_instruction(self, instruction_id, text, after_sequence):
        instruction_id = str(UUID(str(instruction_id)))
        if not isinstance(text, str) or not text.strip() or len(text) > 8000:
            raise RequestLimitError(422, "invalid_instruction", "Enter a nonempty instruction of at most 8,000 characters.")
        with self._lock:
            existing = next((i for i in self._instructions if str(i["id"]) == instruction_id), None)
            if existing is not None:
                if existing["text"] != text:
                    raise _conflict("instruction_conflict", "This instruction ID was already used for different text.")
                # Network retries remain idempotent even after later updates.
                return self._result()
            if self.state == "completed":
                return self._result()
            if self.state != "active":
                raise _conflict("turn_not_active", "This answer is no longer running. Your instruction can be sent as a new message.")
            if type(after_sequence) is not int or after_sequence != len(self._instructions):
                raise _conflict("instruction_sequence", "The instruction order changed. Retry using the acknowledged updates.")
            candidate = [*self._instructions, {"id": instruction_id, "text": text}]
            self._check_bounds(candidate)
            self._instructions = candidate
            self._revision += 1
            self._view = (self._revision, "active")
            self._notify()
            return self._result()

    def cancel(self):
        with self._lock:
            if self.state == "completed":
                return self._result()
            if self.state != "cancelled":
                self._revision += 1
                self._view = (self._revision, "cancelled")
                self.finished_at = self.clock()
                self._notify()
            return self._result()

    def guard_for_revision(self, revision):
        return RevisionGuard(self, revision)

    @contextmanager
    def acceptance_guard(self, revision, response_data):
        # The repository holds this through connection transaction exit/commit.
        # Updates linearize either before this lock or after the accepted turn.
        with self._lock:
            if self._view != (revision, "active"):
                raise TurnSuperseded()
            yield
            self._response = copy.deepcopy(response_data)
            self._view = (revision, "completed")
            self.finished_at = self.clock()

    def accept_replay(self, response):
        with self._lock:
            if self.state == "active":
                # Exact accepted replay is already durable; it cannot be
                # retroactively changed by an instruction delivered afterward.
                self._response = copy.deepcopy(response)
                # The durable answer is authoritative, including its exact
                # ledger, after an API restart or an accepted response replay.
                self._instructions = copy.deepcopy(response.get("instructions", []))
                self._revision = len(self._instructions)
                self._view = (self._revision, "completed")
                self.finished_at = self.clock()

    async def run(self, orchestrator_factory):
        """Yield a single logical stream; replacement waits for old cleanup.

        ``orchestrator_factory(guard_callback)`` must produce an orchestrator
        whose provider cleanup drains to terminal and whose save uses the guard.
        """
        claimed = False

        def claim():
            nonlocal claimed
            with self._lock:
                if self.running:
                    raise _conflict("active_turn_exists", "This answer already has an active stream.")
                self.running = True
                claimed = True
        pump = None
        waiting = []
        normal_end = False
        try:
            await settle(asyncio.create_task(asyncio.to_thread(claim)))
            self._loop = asyncio.get_running_loop()
            self._wake = asyncio.Event()
            revision, snapshot, information = await asyncio.to_thread(self.snapshot)
            yield {"type": "turn", "client_turn_id": self.turn_id, "revision": revision,
                   "instructions": information["instructions"]}
            if information["status"] == "completed":
                yield {"type": "delta", "text": information["response"]["reply"], "revision": revision}
                yield {"type": "done", "response": information["response"], "revision": revision}
                normal_end = True
                return
            while self.state == "active":
                revision, snapshot, information = await asyncio.to_thread(self.snapshot)
                self._wake.clear()
                queue = asyncio.Queue(maxsize=16)
                orchestrator = orchestrator_factory(self.guard_for_revision(revision))

                async def produce():
                    # Cancellation can happen while this task is blocked on
                    # queue.put rather than inside the child generator. Close
                    # that child explicitly and await its provider drain before
                    # advertising a finished pump or starting a replacement.
                    async with aclosing(orchestrator.stream_chat(snapshot)) as source:
                        async for event in source:
                            await queue.put(event)

                pump = asyncio.create_task(produce())
                restart = False
                while True:
                    if self._view[0] != revision or self.state == "cancelled":
                        restart = self.state == "active"
                        if restart:
                            _, _, updated = await asyncio.to_thread(self.snapshot)
                            yield {"type": "reset", "revision": updated["revision"],
                                   "instructions": updated["instructions"],
                                   "message": "Updating your answer with your new instructions."}
                            yield {"type": "status", "stage": "draining"}
                        pump.cancel()
                        try:
                            await settle(pump)
                        except TurnSuperseded:
                            # A queued save may reach its guard just after an
                            # update won. This is the expected obsolete draft.
                            pass
                        pump = None
                        break
                    if pump.done() and queue.empty():
                        pump.result()
                        pump = None
                        if self.state != "completed":
                            raise RuntimeError("Reply ended without an accepted answer")
                        normal_end = True
                        return
                    event_wait = asyncio.create_task(queue.get())
                    wake_wait = asyncio.create_task(self._wake.wait())
                    waiting = [event_wait, wake_wait]
                    done, _ = await asyncio.wait([pump, *waiting], return_when=asyncio.FIRST_COMPLETED)
                    event = event_wait.result() if event_wait in done else None
                    for task in waiting:
                        if not task.done():
                            task.cancel()
                    await asyncio.gather(*waiting, return_exceptions=True)
                    waiting = []
                    if wake_wait in done:
                        self._wake.clear()
                    # A queued delta from the old revision is never forwarded
                    # once a newer instruction has won the acceptance lock.
                    if self._view[0] != revision or self.state == "cancelled":
                        continue
                    if event is not None:
                        if event.get("type") == "done":
                            await asyncio.to_thread(self.accept_replay, event["response"])
                        yield {**event, "revision": revision}
                if not restart:
                    normal_end = True
                    return
                yield {"type": "status", "stage": "updating"}
            normal_end = True
        finally:
            if claimed:
                async def cleanup():
                    for task in waiting:
                        task.cancel()
                    if waiting:
                        await asyncio.gather(*waiting, return_exceptions=True)
                    # A disconnect/navigation/logout invalidates pending
                    # restarts before waiting for provider/thread cleanup; an
                    # accepted commit stays true. Shield *all* of cleanup so a
                    # second cancellation cannot skip this cancellation fence.
                    if not normal_end:
                        await asyncio.to_thread(self.cancel)
                    try:
                        if pump is not None:
                            pump.cancel()
                            await settle(pump)
                    finally:
                        with self._lock:
                            self.running = False
                            if self.state == "active":
                                self._view = (self._revision, "failed")
                                self.finished_at = self.clock()
                        self._wake = None
                        self._loop = None

                await settle(asyncio.create_task(cleanup()))


class ActiveTurnRegistry:
    def __init__(self, max_entries=64, terminal_ttl_seconds=300, clock=time.monotonic):
        if max_entries < 1 or terminal_ttl_seconds <= 0:
            raise ValueError("Registry bounds must be positive")
        self.max_entries = max_entries
        self.terminal_ttl_seconds = terminal_ttl_seconds
        self.clock = clock
        self._lock = threading.Lock()
        self._turns = {}

    def _purge(self):
        now = self.clock()
        for key, turn in list(self._turns.items()):
            if not turn.running and turn.finished_at is not None and now - turn.finished_at >= self.terminal_ttl_seconds:
                del self._turns[key]

    def start(self, request, owner_id, accepted_response=None):
        if request.client_turn_id is None or not owner_id:
            raise ValueError("Steering requires an authenticated owner and turn ID")
        key = (owner_id, request.session_id, str(request.client_turn_id))
        with self._lock:
            self._purge()
            existing = self._turns.get(key)
            if existing is not None:
                if existing.identity != _identity(request):
                    raise SessionConflictError("This turn ID was already used for a different request")
                if existing.running:
                    raise _conflict("active_turn_exists", "This answer already has an active stream.")
                if existing.state == "completed":
                    return existing
                if existing.state == "active":
                    if accepted_response is not None:
                        existing.accept_replay(accepted_response)
                        return existing
                    if _instruction_values(request) != existing._instructions:
                        raise _conflict("instruction_sequence", "Retry with the acknowledged instructions.")
                    return existing
                # A failed/cancelled stream has completely cleaned up; an
                # explicit retry can reconstruct its client-retained ledger.
                supplied = _instruction_values(request)
                if supplied[:len(existing._instructions)] != existing._instructions:
                    raise _conflict("instruction_sequence", "Retry with every acknowledged instruction in its original order.")
                del self._turns[key]
            if len(self._turns) >= self.max_entries:
                raise RequestLimitError(503, "turn_capacity", "Answer update capacity is temporarily unavailable.", 2)
            turn = ActiveTurn(request, owner_id, self.clock)
            if accepted_response is not None:
                # Publish the entry only after durable completion truth has
                # been installed. A concurrent instruction cannot observe an
                # active turn between allocation and replay hydration.
                turn.accept_replay(accepted_response)
            self._turns[key] = turn
            return turn

    def lookup(self, turn_id, owner_id, session_id):
        try:
            key = (owner_id, session_id, str(UUID(str(turn_id))))
        except (TypeError, ValueError, AttributeError):
            raise SessionNotFoundError("Session not found") from None
        with self._lock:
            self._purge()
            turn = self._turns.get(key)
            if turn is None:
                raise SessionNotFoundError("Session not found")
            return turn

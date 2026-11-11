"""Private serving control; completion means engine cleanup AND stream sync.

Active entries temporarily reference private engine state. Terminal entries
retain only safe status metadata, never prompt/token/output-bearing references.
Only the generation thread may acknowledge completion. HTTP cancellation merely
requests it; it cannot release admission or acknowledge its own request.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import threading
import time
from uuid import UUID, uuid4


class ControlBusy(Exception):
    pass


@dataclass
class ControlledGeneration:
    id: str
    created: float
    cancelled: threading.Event = field(default_factory=threading.Event)
    done: threading.Event = field(default_factory=threading.Event)
    context: object | None = None
    queue: object | None = None
    batch: object | None = None
    uid: int | None = None
    pending: bool = False
    failed: bool = False
    queued: bool = False
    finished: float | None = None


class GenerationControl:
    def __init__(self, clock=time.monotonic, max_entries=64, ttl_seconds=300):
        self.clock, self.max_entries, self.ttl = clock, max_entries, ttl_seconds
        self.epoch = uuid4().hex
        self._entries: dict[str, ControlledGeneration] = {}
        self._lock = threading.RLock()
        self._active = None
        self.engine_thread: int | None = None
        # Set only after default-model loading and an engine-thread device
        # barrier. This is scheduling readiness, not a warm-cache/latency claim.
        self.engine_ready = threading.Event()

    def mark_engine_ready(self):
        if threading.get_ident() != self.engine_thread:
            raise RuntimeError("Only the generation thread can declare readiness")
        self.engine_ready.set()

    def claim(self, identifier):
        key = str(UUID(str(identifier)))
        with self._lock:
            now = self.clock()
            for old, entry in list(self._entries.items()):
                if entry.finished is not None and now - entry.finished >= self.ttl:
                    del self._entries[old]
            if key in self._entries or self._active is not None or len(self._entries) >= self.max_entries:
                raise ControlBusy()
            entry = ControlledGeneration(key, now)
            self._entries[key] = entry
            self._active = key
            return entry

    def get(self, identifier):
        try:
            key = str(UUID(str(identifier)))
        except (ValueError, TypeError, AttributeError):
            return None
        with self._lock:
            return self._entries.get(key)

    def cancel(self, entry):
        with self._lock:
            if not entry.done.is_set():
                entry.cancelled.set()
                if entry.context is not None:
                    entry.context.stop()

    def bind_context(self, entry, context):
        with self._lock:
            if entry.done.is_set():
                raise RuntimeError("Completed generation cannot bind engine state")
            entry.context = context
            if entry.cancelled.is_set():
                context.stop()

    def snapshot(self, entry):
        with self._lock:
            terminal = entry.done.is_set()
            state = ("failed" if entry.failed else "stopped" if entry.cancelled.is_set() else "completed") if terminal else (
                "stopping" if entry.cancelled.is_set() else "running" if entry.context is not None else "queued")
            return {"generation_id": entry.id, "epoch": self.epoch, "state": state,
                    "completion_confirmed": terminal}

    def acknowledge(self, entry, synchronize, *, no_work=False):
        """Called at an engine boundary, after UID removal/cache handling.

        ``no_work`` is allowed only for rejected HTTP requests never enqueued.
        Queued requests, including pre-cancelled ones, require the engine fence.
        A synchronization failure leaves the generation occupied, fail closed.
        """
        if not no_work:
            if threading.get_ident() != self.engine_thread:
                raise RuntimeError("Only the generation thread can acknowledge completion")
            with self._lock:
                if entry.done.is_set():
                    return True
            if entry.batch is not None and entry.batch._find_uids([entry.uid]):
                return False
            synchronize()
            if entry.batch is not None and entry.batch._find_uids([entry.uid]):
                raise RuntimeError("Generation still exists after synchronization")
        elif entry.queued or entry.context is not None:
            raise RuntimeError("Queued work requires an engine acknowledgement")
        with self._lock:
            if entry.done.is_set():
                return True
            queue = entry.queue if entry.cancelled.is_set() else None
            # Break every registry -> engine/private-content reference before
            # publishing terminal status. The HTTP consumer retains its own
            # queue and receives a sentinel below; the registry keeps no copy.
            entry.context = entry.queue = entry.batch = entry.uid = None
            entry.pending = False
            entry.finished = self.clock()
            entry.done.set()
            if self._active == entry.id:
                self._active = None
        # Native batched cancellation removes a UID without ending its response
        # queue. Wake the original HTTP consumer ONLY after the engine fence.
        if queue is not None:
            queue.put(None)
        return True

    def pending(self):
        with self._lock:
            return [entry for entry in self._entries.values() if entry.pending and not entry.done.is_set()]

    def removed(self, batch, uids):
        with self._lock:
            for entry in self._entries.values():
                if entry.batch is batch and entry.uid in uids:
                    entry.pending = True

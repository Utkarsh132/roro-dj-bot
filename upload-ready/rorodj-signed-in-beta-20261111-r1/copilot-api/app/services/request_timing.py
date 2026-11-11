"""Bounded, content-free timing across one private HTTP request.

Durations use one monotonic clock. Nested/concurrent spans overlap and must not
be added to reconstruct total latency. ContextVar propagation carries the same
collector into asyncio tasks and ``asyncio.to_thread`` workers; a lock protects
the small numeric accumulator. No caller-supplied identifier is trusted.
"""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
import math
import threading
import time
from uuid import uuid4


STAGES = frozenset({
    "body_read", "authentication", "authorization", "audio_preflight", "admission",
    "active_turn", "history_load", "audio_evidence_load", "knowledge_retrieval",
    "pronunciation", "website_verification", "provider_drain", "provider_prompt_build",
    "music_catalogue", "provider_terminal_confirmation",
    "provider_prompt_count", "continuation_authorization",
})
MARKS = frozenset({"response_headers", "response_first_body", "entry_to_provider_submit",
                   "entry_to_provider_headers", "entry_to_provider_content",
                   "entry_to_first_delta", "entry_to_acceptance"})
_current: ContextVar[RequestTiming | None] = ContextVar("roro_request_timing", default=None)


class RequestTiming:
    def __init__(self, *, clock=time.perf_counter):
        self.request_id = uuid4().hex
        self.clock = clock
        self.started = clock()
        self._values: dict[str, float | int] = {}
        self._lock = threading.Lock()

    def elapsed(self) -> float:
        return round(max(0.0, (self.clock() - self.started) * 1000), 3)

    def record(self, stage: str, seconds: float) -> None:
        if stage not in STAGES:
            raise ValueError("Unknown timing stage")
        if not math.isfinite(seconds) or seconds < 0:
            return
        duration, count = f"api_{stage}_ms", f"api_{stage}_count"
        with self._lock:
            self._values[duration] = round(self._values.get(duration, 0) + seconds * 1000, 3)
            self._values[count] = self._values.get(count, 0) + 1

    def mark(self, name: str) -> None:
        if name not in MARKS:
            raise ValueError("Unknown timing milestone")
        with self._lock:
            self._values.setdefault(f"api_{name}_ms", self.elapsed())

    def snapshot(self) -> dict[str, float | int]:
        with self._lock:
            values = dict(self._values)
        # A snapshot is observed before delivery, not proof of browser paint or
        # HTTP completion. Middleware logs api_total_ms after cleanup finishes.
        values["api_elapsed_ms"] = self.elapsed()
        return values


def current_timing() -> RequestTiming | None:
    return _current.get()


def timing_snapshot() -> dict[str, float | int]:
    value = current_timing()
    try:
        return value.snapshot() if value else {}
    except Exception:
        return {}


def timing_correlation() -> dict[str, str]:
    value = current_timing()
    return {"request_id": value.request_id} if value else {}


def mark_timing(name: str) -> None:
    value = current_timing()
    if value:
        try:
            value.mark(name)
        except Exception:
            pass


@contextmanager
def timing_stage(name: str):
    value = current_timing()
    try:
        started = value.clock() if value else None
    except Exception:
        value, started = None, None
    try:
        yield
    finally:
        if value is not None:
            try:
                value.record(name, value.clock() - started)
            except Exception:
                pass

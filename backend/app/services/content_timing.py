"""Bounded numeric observations, never content or a claim of browser delivery.

Each collector uses its own monotonic origin. Gaps are between nonempty content
events, not transport keepalives. Characters are Python Unicode code points.
Up to 4,096 gaps are retained; max/counts cover all events. The nearest-rank p95
is exact only when ``gap_p95_exact`` is 1 (otherwise it describes the retained
prefix, explicitly flagged by ``gap_overflow_count``). No observer owns text.
"""
from __future__ import annotations

import math
import re
import time
from itertools import islice


SURFACES = frozenset({"provider_raw", "provider_visible", "api_delta_dispatch"})
MAX_GAP_SAMPLES = 4096


class ContentGapObserver:
    __slots__ = ("surface", "clock", "started", "first", "last", "count", "chars",
                 "gaps", "max_gap", "overflow", "failures", "sample_limit")

    def __init__(self, surface: str, *, clock=time.perf_counter,
                 started: float | None = None, sample_limit: int = MAX_GAP_SAMPLES):
        if surface not in SURFACES or type(sample_limit) is not int or not 1 <= sample_limit <= MAX_GAP_SAMPLES:
            raise ValueError("Unknown content timing surface or invalid sample bound")
        self.surface, self.clock, self.sample_limit = surface, clock, sample_limit
        self.first = self.last = None
        self.count = self.chars = self.overflow = self.failures = 0
        self.gaps = []
        self.max_gap = 0.0
        try:
            self.started = clock() if started is None else started
            if not math.isfinite(self.started):
                raise ValueError
        except Exception:
            self.started = None
            self.failures = 1

    def observe(self, chars: int) -> None:
        try:
            if type(chars) is not int or chars <= 0:
                return
            now = self.clock()
            if self.started is None or not math.isfinite(now) or now < self.started or self.last is not None and now < self.last:
                raise ValueError
            if not math.isfinite((now - self.started) * 1000):
                raise ValueError
            gap = (now - self.last) * 1000 if self.last is not None else None
            if gap is not None and not math.isfinite(gap):
                raise ValueError
            self.first = now if self.first is None else self.first
            if gap is not None:
                self.max_gap = max(self.max_gap, gap)
                if len(self.gaps) < self.sample_limit:
                    self.gaps.append(gap)
                else:
                    self.overflow += 1
            self.last = now
            self.count += 1
            self.chars += chars
        except Exception:
            self.failures += 1

    def snapshot(self) -> dict[str, float | int]:
        values = {"chunk_count": self.count, "chars": self.chars,
                  "gap_count": max(0, self.count - 1), "gap_sample_count": len(self.gaps),
                  "gap_overflow_count": self.overflow, "gap_p95_exact": int(not self.overflow and not self.failures),
                  "observation_failures": self.failures, "gap_max_ms": round(self.max_gap, 3)}
        if self.gaps:
            ordered = sorted(self.gaps)
            values["gap_p95_ms"] = round(ordered[math.ceil(len(ordered) * .95) - 1], 3)
        if self.first is not None:
            values["first_content_ms"] = round((self.first - self.started) * 1000, 3)
            values["last_content_ms"] = round((self.last - self.started) * 1000, 3)
        return {self.surface + "_" + key: value for key, value in values.items()}


def create_content_observer(surface: str, **kwargs) -> ContentGapObserver | None:
    """A missing collector means unavailable evidence, never a failed answer."""
    try:
        return ContentGapObserver(surface, **kwargs)
    except Exception:
        return None


def observe_content(observer, chars: int) -> None:
    """A diagnostics implementation failure must never interrupt a response."""
    try:
        observer.observe(chars)
    except Exception:
        pass


def content_snapshot(observer) -> dict[str, float | int]:
    try:
        return observer.snapshot()
    except Exception:
        return {}


def numeric_metrics(metrics) -> dict[str, float | int]:
    """Only bounded-shape numeric observations enter per-attempt diagnostics."""
    try:
        return {key: value for key, value in islice(metrics.items(), 256)
                if isinstance(key, str) and re.fullmatch(r"[a-z][a-z0-9_]{0,95}", key)
                and isinstance(value, (int, float)) and not isinstance(value, bool)
                and math.isfinite(value) and value >= 0}
    except Exception:
        return {}


def diagnostic_log(logger, event: str, extra: dict) -> None:
    try:
        logger.info(event, extra=extra)
    except Exception:
        pass

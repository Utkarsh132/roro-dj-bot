"""Bounded admission; public candidates use a shared durable gate, no queue.

Authenticate and check ownership before calling ``acquire``. Rate accounting is
separate so cheap private routes can be limited without consuming model capacity.
One controller must be shared by the application's single serving process.
Legacy development mode remains process-local. Public signed-in mode must opt
into database-authoritative accounting shared by every model-serving replica.
"""

from __future__ import annotations

import asyncio
from collections import OrderedDict, deque
from contextvars import ContextVar
from dataclasses import dataclass
import math
import logging
import re
import threading
import time
from typing import Callable
from urllib.parse import urlsplit

import httpx

logger = logging.getLogger(__name__)
_current_permit = ContextVar("copilot_admission_permit", default=None)


async def reserve_generation_pass(*, expected_previous=None):
    """Persist bounded compute ownership before generation/correction/continuation.

    Context propagates to the steering pump. Unit services without an HTTP
    admission context keep their existing behavior; public routes always own a
    durable permit. The worker transaction is joined even during cancellation.
    """
    permit = _current_permit.get()
    if permit is not None and permit.controller.store is not None:
        from app.services.generation_lifecycle import owned_thread
        if expected_previous is None:
            return await owned_thread(permit.controller.store.reserve_pass, permit.lease_id, permit.ownership_token)
        return await owned_thread(permit.controller.store.reserve_pass, permit.lease_id,
                                  permit.ownership_token, expected_previous=expected_previous)
    if expected_previous is not None:
        # Legacy/unit callers retain initial-generation behavior, but cannot
        # obtain a tail from a process-local counter or an unowned request.
        raise RequestLimitError(409, "continuation_unavailable",
                                "Continuation ownership is unavailable. Your request is retained.")
    return None


class RequestLimitError(Exception):
    def __init__(self, status_code: int, code: str, message: str, retry_after: int = 1):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.retry_after = max(1, int(retry_after))

    def public_details(self) -> dict:
        return {"detail": str(self), "code": self.code}


class WorkDeadlineExceeded(RequestLimitError):
    def __init__(self):
        super().__init__(504, "request_timeout", "The request timed out; no incomplete turn was saved.")


class SlidingWindowLimiter:
    """No identity eviction during an active window, so churn cannot bypass limits."""

    def __init__(self, limit: int, window_seconds: float = 60, max_identities: int = 2048,
                 clock: Callable[[], float] = time.monotonic):
        if limit < 1 or window_seconds <= 0 or max_identities < 1:
            raise ValueError("Limiter bounds must be positive")
        self.limit = limit
        self.window_seconds = window_seconds
        self.max_identities = max_identities
        self.clock = clock
        self._identities: OrderedDict[str, deque[float]] = OrderedDict()
        self._lock = threading.Lock()

    def consume(self, identity: str) -> None:
        if not identity:
            raise ValueError("A validated identity is required")
        now = self.clock()
        cutoff = now - self.window_seconds
        with self._lock:
            # At most max_identities entries, not an unbounded attacker key cache.
            expired = [key for key, values in self._identities.items() if values[-1] <= cutoff]
            for key in expired:
                del self._identities[key]
            values = self._identities.get(identity)
            if values is None:
                if len(self._identities) >= self.max_identities:
                    oldest = min(values[0] for values in self._identities.values())
                    raise RequestLimitError(503, "limiter_capacity", "Request capacity is temporarily unavailable.",
                                            math.ceil(oldest + self.window_seconds - now))
                values = deque()
                self._identities[identity] = values
            while values and values[0] <= cutoff:
                values.popleft()
            if len(values) >= self.limit:
                raise RequestLimitError(429, "rate_limited", "Too many requests. Please wait and retry.",
                                        math.ceil(values[0] + self.window_seconds - now))
            values.append(now)
            self._identities.move_to_end(identity)


class AdmissionPermit:
    """Acquired before streaming headers; released even on disconnect or failure.

The process timer starts at acquisition and includes preparation and bounded
correction. Durable requests also share one120-second window from their first
persisted admission, including retry idle time; reacquisition cannot renew it.
Cleanup still joins actual native completion after the work timer expires.
Use inside the stream and release from response cleanup if the iterator never
starts. ``release`` is idempotent.
"""

    def __init__(self, controller: AdmissionController, identity: str, lease_id=None, ownership_token=None):
        self.controller = controller
        self.identity = identity
        self.acquired_at = time.monotonic()
        self.released = False
        self._timeout = None
        self.lease_id, self.ownership_token = lease_id, ownership_token
        self._context_token = None
        self._release_lock = threading.Lock()

    async def __aenter__(self):
        remaining = self.controller.timeout_seconds - (time.monotonic() - self.acquired_at)
        if self.controller.store is not None:
            from app.services.generation_lifecycle import owned_thread
            lookup_started = time.monotonic()
            try:
                logical_remaining = await owned_thread(self.controller.store.remaining_time,
                    self.lease_id, self.ownership_token)
            except BaseException:
                # No provider work can start before __aenter__ succeeds. Join
                # this unused acquisition's release even if its read was
                # cancelled; unavailable ownership remains fail-closed.
                await self.release_async()
                raise
            remaining = min(
                self.controller.timeout_seconds - (time.monotonic() - self.acquired_at),
                logical_remaining - (time.monotonic() - lookup_started))
        if remaining <= 0:
            await self.release_async()
            raise WorkDeadlineExceeded()
        self._timeout = asyncio.timeout(remaining)
        await self._timeout.__aenter__()
        self._context_token = _current_permit.set(self)
        return self

    async def __aexit__(self, exc_type, exc, traceback):
        try:
            from app.services.generation_lifecycle import ProviderDrainError
            if isinstance(exc, ProviderDrainError):
                # Persist quarantine BEFORE release; another replica must not
                # acquire in the gap between context exit and route handling.
                try:
                    await self.controller.quarantine_generation_async()
                except BaseException as cleanup_error:
                    # A joined DB wait can be cancelled. Close this context's
                    # timer too, so it cannot later cancel unrelated work after
                    # the caller handles that cancellation.
                    await self._finish_timeout(type(cleanup_error), cleanup_error, cleanup_error.__traceback__)
                    raise
            return await self._finish_timeout(exc_type, exc, traceback)
        finally:
            if self._context_token is not None:
                try:
                    _current_permit.reset(self._context_token)
                except ValueError:
                    _current_permit.set(None)
                self._context_token = None
            await self.release_async()

    async def _finish_timeout(self, exc_type, exc, traceback):
        if self._timeout is not None:
            try:
                return await self._timeout.__aexit__(exc_type, exc, traceback)
            except TimeoutError as timeout:
                raise WorkDeadlineExceeded() from timeout

    async def release_async(self):
        if self.controller.store is None:
            self.release()
            return
        # SQLite lock waits and remote DB failures must not freeze the request
        # loop. Join the worker despite cancellation; only release() decides
        # whether the durable lease actually closed or remains fail-closed.
        from app.services.generation_lifecycle import owned_thread
        await owned_thread(self.release)

    def release(self):
        if self.controller.store is not None:
            with self._release_lock:
                if self.released or self.controller._generation_blocked:
                    return
                try:
                    self.released = self.controller.store.release(self.lease_id, self.ownership_token)
                except RequestLimitError:
                    # Do not pretend an unavailable DB released a durable
                    # slot. A later cleanup can retry after service recovery.
                    logger.warning("admission.release_unavailable")
            return
        with self.controller._lock:
            if self.released:
                return
            self.released = True
            self.controller._active -= 1
            remaining = self.controller._users[self.identity] - 1
            if remaining:
                self.controller._users[self.identity] = remaining
            else:
                del self.controller._users[self.identity]


class LoginHashPermit:
    """Separate bounded CPU-hash capacity; cancellation cannot free a live hash.

    Argon2 work in a thread cannot be stopped. ``run_hash`` shields its worker
    and re-raises cancellation only after it finishes, retaining this permit.
    This avoids admitting unlimited abandoned hashes into the executor queue.
    """

    def __init__(self, controller):
        self.controller = controller
        self.released = False
        self._pending = None
        self._release_requested = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, traceback):
        self.release()

    async def run_hash(self, function, *args):
        if self.released or self._pending is not None:
            raise RuntimeError("A hash permit is single-use")
        task = self._pending = asyncio.create_task(asyncio.to_thread(function, *args))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError as cancelled:
            while not task.done():
                try:
                    await asyncio.shield(task)
                except asyncio.CancelledError:
                    continue
                except Exception:
                    break
            # Retrieve a worker failure so cancellation never leaks a private
            # exception or causes an unhandled task warning.
            if task.done() and not task.cancelled():
                try:
                    task.result()
                except Exception:
                    pass
            raise cancelled

    def release(self):
        if self._pending is not None and not self._pending.done():
            if not self._release_requested:
                self._release_requested = True
                self._pending.add_done_callback(lambda _: self.release())
            return
        with self.controller._lock:
            if not self.released:
                self.released = True
                self.controller._login_active -= 1


class AdmissionController:
    def __init__(self, settings, *, session_factory=None):
        self.global_limit = settings.global_max_inflight
        self.user_limit = settings.user_max_inflight
        self.timeout_seconds = settings.expensive_request_timeout_seconds
        self.login_limit = getattr(settings, "login_max_inflight", 2)
        if self.global_limit < 1 or self.user_limit < 1 or self.timeout_seconds <= 0 or self.login_limit < 1:
            raise ValueError("Admission bounds must be positive")
        self.user_rate = SlidingWindowLimiter(settings.user_requests_per_minute,
                                             max_identities=settings.limiter_max_identities)
        self.login_rate = SlidingWindowLimiter(settings.login_attempts_per_minute,
                                              max_identities=settings.limiter_max_identities)
        self._active = 0
        self._generation_blocked = False
        self._login_active = 0
        self._users: dict[str, int] = {}
        self._lock = threading.Lock()
        self.store = None
        if getattr(settings, "durable_admission_enabled", False):
            if session_factory is None or self.global_limit != 1 or self.user_limit != 1:
                raise ValueError("Durable single-slot admission needs its authoritative session factory")
            from app.services.durable_admission import DurableAdmissionStore
            self.store = DurableAdmissionStore(session_factory, settings)

    def consume_rate(self, user_id: str) -> None:
        if self.store is not None:
            self.store.consume_rate(user_id)
        else:
            self.user_rate.consume(user_id)

    async def consume_rate_async(self, user_id: str) -> None:
        if self.store is None:
            self.consume_rate(user_id)
            return
        from app.services.generation_lifecycle import owned_thread
        await owned_thread(self.consume_rate, user_id)

    def consume_login(self, remote_ip: str) -> None:
        # Use the actual trusted ASGI peer, not arbitrary X-Forwarded-For input.
        self.login_rate.consume(remote_ip or "unknown-peer")

    def acquire(self, user_id: str, *, dedupe_key=None, request_fingerprint=None) -> AdmissionPermit:
        if not user_id:
            raise ValueError("A validated user identity is required")
        if self.store is not None:
            if self._generation_blocked:
                raise RequestLimitError(503, "generation_recovery_required", "Model completion needs a recovery check.", 5)
            if dedupe_key is None:
                from app.services.durable_admission import request_binding
                dedupe_key, request_fingerprint = request_binding(user_id, "work", None, "0" * 64)
            lease, nonce = self.store.acquire(user_id, dedupe_key, request_fingerprint)
            return AdmissionPermit(self, user_id, lease, nonce)
        with self._lock:
            if self._generation_blocked:
                raise RequestLimitError(503, "generation_recovery_required",
                    "The previous model request could not be confirmed complete. Model access needs a recovery check.", 5)
            if self._users.get(user_id, 0) >= self.user_limit:
                raise RequestLimitError(429, "per_user_busy", "Your previous request is still running.", 2)
            if self._active >= self.global_limit:
                raise RequestLimitError(503, "server_busy", "The model host is busy. Please retry shortly.", 2)
            self._active += 1
            self._users[user_id] = self._users.get(user_id, 0) + 1
        return AdmissionPermit(self, user_id)

    async def acquire_chat(self, user_id, *, dedupe_key, request_fingerprint):
        return await self.acquire_async(user_id, dedupe_key=dedupe_key, request_fingerprint=request_fingerprint)

    async def acquire_async(self, user_id, *, dedupe_key=None, request_fingerprint=None):
        # A cancelled caller must join acquisition and return its unused slot;
        # ordinary asyncio.to_thread alone could abandon a committed lease.
        task = asyncio.create_task(asyncio.to_thread(self.acquire, user_id,
            dedupe_key=dedupe_key, request_fingerprint=request_fingerprint))
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            from app.services.generation_lifecycle import settle
            try:
                permit = await settle(task)
                await permit.release_async()
            except Exception:
                pass
            raise

    def acquire_login(self) -> LoginHashPermit:
        with self._lock:
            if self._login_active >= self.login_limit:
                raise RequestLimitError(503, "login_busy", "Sign-in capacity is busy. Please retry shortly.", 2)
            self._login_active += 1
        return LoginHashPermit(self)

    def login_capacity(self):
        with self._lock:
            return {"active": self._login_active, "limit": self.login_limit, "queue_limit": 0}

    def capacity(self) -> dict:
        if self.store is not None:
            value = self.store.capacity()
            if self._generation_blocked:
                value.update(available=0, recovery_required=True)
            return value
        with self._lock:
            return {"scope": "process", "active": self._active, "limit": self.global_limit,
                    "available": 0 if self._generation_blocked else max(0, self.global_limit - self._active), "queue_depth": 0,
                    "queue_limit": 0, "request_timeout_seconds": self.timeout_seconds}

    async def capacity_async(self) -> dict:
        if self.store is None:
            return self.capacity()
        from app.services.generation_lifecycle import owned_thread
        return await owned_thread(self.capacity)

    def quarantine_generation(self):
        # A disconnect/timeout is not an upstream cancellation acknowledgement.
        # No timer or /health result can safely reopen this process-local gate.
        with self._lock:
            self._generation_blocked = True
        if self.store is not None:
            try:
                self.store.quarantine()
            except RequestLimitError:
                logger.warning("admission.quarantine_unavailable")

    async def quarantine_generation_async(self):
        if self.store is None:
            self.quarantine_generation()
            return
        from app.services.generation_lifecycle import owned_thread
        await owned_thread(self.quarantine_generation)


@dataclass(frozen=True)
class ProviderReadiness:
    reachable: bool
    ready: bool
    reason: str


class ReadinessProbe:
    """TTL-cached lightweight model inventory probe, never a generation request.

Native `ready` means the provider advertises an available model. When private
MLX control is configured, authenticated engine readiness is required as well.
Neither result promises warm caches or a successful generation. Capacity is
separate, and these checks never submit generation requests.
"""

    def __init__(self, settings, *, transport=None, clock=time.monotonic):
        self.settings = settings
        self.transport = transport
        self.clock = clock
        self._cached: ProviderReadiness | None = None
        self._checked_at = float("-inf")
        self._lock = asyncio.Lock()

    async def check(self) -> ProviderReadiness:
        async with self._lock:
            if self._cached is not None and self.clock() - self._checked_at < self.settings.readiness_cache_seconds:
                return self._cached
            provider = self.settings.model_provider
            if provider == "fallback":
                result = ProviderReadiness(True, True, "deterministic_fallback")
            elif provider not in {"mlx", "ollama"}:
                result = ProviderReadiness(False, False, "unsupported_provider")
            else:
                base = self.settings.mlx_url if provider == "mlx" else self.settings.ollama_url
                path = "/v1/models" if provider == "mlx" else "/api/tags"
                try:
                    async with httpx.AsyncClient(timeout=self.settings.readiness_probe_timeout_seconds,
                                                 transport=self.transport) as client:
                        response = await client.get(base.rstrip("/") + path)
                    if not response.is_success:
                        result = ProviderReadiness(True, False, "provider_not_ready")
                    else:
                        try:
                            payload = response.json()
                            models = payload.get("data" if provider == "mlx" else "models", [])
                            ready = isinstance(models, list) and bool(models)
                            if provider == "ollama" and ready:
                                ready = any(item.get("name") == self.settings.model_name for item in models
                                            if isinstance(item, dict))
                            result = ProviderReadiness(True, ready, "model_advertised" if ready else "model_not_advertised")
                            if ready and provider == "mlx" and getattr(self.settings, "mlx_control_key", None):
                                result = await self._controlled_engine_readiness()
                        except (ValueError, AttributeError):
                            result = ProviderReadiness(True, False, "invalid_model_inventory")
                except httpx.HTTPError:
                    result = ProviderReadiness(False, False, "provider_unavailable")
            self._cached, self._checked_at = result, self.clock()
            return result

    async def _controlled_engine_readiness(self) -> ProviderReadiness:
        """Inventory can answer before model loading/engine synchronization ends."""
        unavailable = ProviderReadiness(True, False, "model_engine_unavailable")
        base = self.settings.mlx_url
        parsed = urlsplit(base)
        # Settings enforces this too; keep the control credential boundary here
        # for alternate configuration providers and tests. Never follow redirects
        # or route this authenticated request through environment HTTP proxies.
        if (parsed.scheme != "http" or parsed.hostname not in {"127.0.0.1", "localhost", "::1"}
                or parsed.username or parsed.password or parsed.query or parsed.fragment
                or parsed.path not in {"", "/"}):
            return unavailable
        try:
            async with httpx.AsyncClient(timeout=self.settings.readiness_probe_timeout_seconds,
                                         transport=self.transport, trust_env=False) as client:
                response = await client.get(base.rstrip("/") + "/roro/capabilities",
                    headers={"X-Roro-Model-Control": self.settings.mlx_control_key.get_secret_value()})
            data = response.json()
            if (not isinstance(data, dict) or data.get("protocol") != "roro-generation-control-v1"
                    or not isinstance(data.get("epoch"), str)
                    or re.fullmatch(r"[0-9a-fA-F]{32}", data["epoch"]) is None):
                return unavailable
            if response.status_code == 200 and data.get("engine_ready") is True:
                return ProviderReadiness(True, True, "model_engine_ready")
            if (response.status_code in {200, 503} and data.get("engine_ready") is False
                    and data.get("error") == "engine_initializing"):
                return ProviderReadiness(True, False, "model_engine_initializing")
        except (httpx.HTTPError, ValueError, TypeError, AttributeError):
            pass
        return unavailable

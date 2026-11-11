"""Authoritative, fail-closed admission for replicas sharing one inference host.

Only the short accounting transaction holds a database lock. The model slot is
durable data, not a connection held for a generation. Crash recovery never uses
a TTL: elapsed time cannot prove that a disconnected model stopped decoding.
Output-token units are conservative reservations (500 per admitted generation
pass), not measured/billed tokens. No prompt, answer, credential or audio is
stored here. All replicas sharing the model must use this same database.

The fixed120-second logical window uses first-admission UTC in the existing
lease. Retry idle time counts; expiry refuses new work but never proves native
completion. Replica clocks must be trustworthy/synchronized. A local monotonic
timer enforces the remaining window within each admission.
"""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import math
import re
import time
from uuid import uuid4

from sqlalchemy import delete, func, select
from sqlalchemy.exc import SQLAlchemyError

from app.db.models import (CopilotAdmissionStateModel as State, CopilotRequestLeaseModel as Lease,
                           CopilotUsageDayModel as Usage, CopilotRateEventModel as Rate)


SLOT = "inference"
HASH = re.compile(r"^[a-f0-9]{64}$")
# One fixed elapsed window per logical request, including retry idle time.
# This is not a TTL for the native slot: only acknowledgement can release it.
LOGICAL_TURN_SECONDS = 120.0


def unavailable():
    from app.services.admission import RequestLimitError
    return RequestLimitError(503, "admission_unavailable", "Usage capacity could not be verified. Please retry; your request is retained.", 2)


def limited(status, code, message, retry_after=2):
    from app.services.admission import RequestLimitError
    return RequestLimitError(status, code, message, retry_after)


class DurableAdmissionStore:
    def __init__(self, factory, settings, *, clock=time.time):
        self.factory, self.settings, self.clock = factory, settings, clock

    @contextmanager
    def transaction(self):
        try:
            with self.factory() as db, db.begin():
                # SQLite has no row-level FOR UPDATE. Serialize only this tiny
                # accounting transaction, never provider work or HTTP delivery.
                if db.bind.dialect.name == "sqlite":
                    db.connection().exec_driver_sql("BEGIN IMMEDIATE")
                state = db.scalar(select(State).where(State.id == SLOT).with_for_update())
                if state is None:
                    state = State(id=SLOT, recovery_required=False)
                    db.add(state)
                    db.flush()
                yield db, state
        except SQLAlchemyError:
            raise unavailable() from None

    def _day(self, now):
        return datetime.fromtimestamp(now, timezone.utc).date().isoformat()

    def _remaining_time(self, lease, now):
        """Use persisted first admission, never a new retry's start time.

        SQLite returns timezone-naive UTC values for DateTime(timezone=True).
        Store-using replicas require a trustworthy synchronized UTC clock;
        monotonic timers separately bound work within each process. A future
        creation timestamp fails closed, allowing only database microsecond
        rounding. No expiry here marks native work complete or clears a slot.
        """
        created = lease.created_at
        if not isinstance(created, datetime) or not math.isfinite(now):
            raise unavailable()
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        age = now - created.timestamp()
        if age < -0.000001:
            raise unavailable()
        remaining = LOGICAL_TURN_SECONDS - max(0.0, age)
        if remaining <= 0:
            from app.services.admission import WorkDeadlineExceeded
            raise WorkDeadlineExceeded()
        return remaining

    def remaining_time(self, lease_id, nonce):
        """Read the owned logical deadline before starting a request context."""
        with self.transaction() as (db, state):
            lease = db.get(Lease, lease_id)
            if (state.recovery_required or state.active_lease_id != lease_id or lease is None
                    or lease.state != "active" or lease.ownership_token != nonce):
                raise limited(503, "generation_recovery_required", "Generation ownership could not be verified.", 5)
            return self._remaining_time(lease, self.clock())

    def _usage(self, db, scope, day):
        value = db.get(Usage, (scope, day))
        if value is None:
            value = Usage(scope=scope, day=day, requests=0, reserved_output_tokens=0, charged_output_tokens=0)
            db.add(value)
        return value

    def _rate(self, db, owner, now):
        db.execute(delete(Rate).where(Rate.created_at <= now - 60))
        count = db.scalar(select(func.count()).select_from(Rate).where(Rate.owner_id == owner))
        if count >= self.settings.user_requests_per_minute:
            first = db.scalar(select(func.min(Rate.created_at)).where(Rate.owner_id == owner))
            raise limited(429, "rate_limited", "Too many requests. Please wait and retry.", math.ceil(first + 60 - now))
        db.add(Rate(owner_id=owner, created_at=now))

    def consume_rate(self, owner):
        # Cheap private routes share the authoritative account burst budget;
        # admitted chat requests charge it atomically with their slot below.
        with self.transaction() as (db, _):
            self._rate(db, owner, self.clock())

    def acquire(self, owner, dedupe_key, fingerprint):
        if not owner or not HASH.fullmatch(dedupe_key) or not HASH.fullmatch(fingerprint):
            raise ValueError("Validated identity and hashed request binding required")
        nonce = str(uuid4())
        with self.transaction() as (db, state):
            # Read time after the accounting lock is obtained. A blocked retry
            # cannot use a stale pre-lock observation to renew an expired turn.
            now = self.clock()
            day = self._day(now)
            if state.recovery_required:
                raise limited(503, "generation_recovery_required", "The previous model request needs a completion recovery check.", 5)
            if state.active_lease_id:
                current = db.get(Lease, state.active_lease_id)
                same_owner = current is not None and current.owner_id == owner
                raise limited(429 if same_owner else 503, "per_user_busy" if same_owner else "server_busy",
                    "Your previous request is still running." if same_owner else "The model host is busy. Please retry shortly.")
            previous = db.scalar(select(Lease).where(Lease.dedupe_key == dedupe_key))
            if previous is not None and (previous.owner_id != owner or previous.request_fingerprint != fingerprint):
                raise limited(409, "request_conflict", "This request ID was already used for a different request.")
            if previous is not None and (previous.max_passes != self.settings.copilot_max_generation_passes
                    or previous.tokens_per_pass != self.settings.copilot_output_tokens_per_pass):
                raise limited(409, "quota_policy_changed", "Usage policy changed. Your request is retained; submit it as a new request.")
            if previous is not None:
                self._remaining_time(previous, now)
            attempts = previous.attempts if previous else 0
            if previous is not None and previous.admissions >= 4:
                raise limited(429, "turn_retry_exhausted", "This request reached its retry limit. Your request is retained; start a new request when quota permits.", 60)
            remaining = self.settings.copilot_max_generation_passes - attempts
            if remaining <= 0:
                raise limited(429, "turn_budget_exhausted", "This answer reached its generation limit. Your request is retained; start a new request when quota permits.", 60)
            reservation = remaining * self.settings.copilot_output_tokens_per_pass
            account = self._usage(db, "account:" + owner, day)
            total = self._usage(db, "global", day)
            retry = max(1, math.ceil(datetime.fromtimestamp(now, timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0).timestamp() + 86400 - now))
            new_request = previous is None
            for usage, request_limit, token_limit, code in (
                (account, self.settings.copilot_daily_requests, self.settings.copilot_daily_output_tokens, "daily_quota_exhausted"),
                (total, self.settings.copilot_global_daily_requests, self.settings.copilot_global_daily_output_tokens, "global_usage_stop"),
            ):
                if (new_request and usage.requests >= request_limit
                        or usage.charged_output_tokens + usage.reserved_output_tokens + reservation > token_limit):
                    raise limited(429 if code == "daily_quota_exhausted" else 503, code,
                        "Your daily Copilot budget is used. Your request is retained." if code == "daily_quota_exhausted"
                        else "Copilot has reached its daily usage stop. Your account and request are retained.", retry)
            # Busy/quota/conflicting requests above never consume account rate,
            # request count or token reservation. All mutations commit together.
            self._rate(db, owner, now)
            for usage in (account, total):
                usage.requests += int(new_request)
                usage.reserved_output_tokens += reservation
            if previous is None:
                previous = Lease(id=str(uuid4()), owner_id=owner, dedupe_key=dedupe_key,
                    request_fingerprint=fingerprint, ownership_token=nonce, state="active", usage_day=day,
                    attempts=0, admissions=1, attempts_at_acquire=0, reserved_output_tokens=reservation,
                    created_at=datetime.fromtimestamp(now, timezone.utc))
                previous.max_passes = self.settings.copilot_max_generation_passes
                previous.tokens_per_pass = self.settings.copilot_output_tokens_per_pass
                db.add(previous)
            else:
                previous.ownership_token = nonce
                previous.admissions += 1
                previous.state = "active"
                previous.usage_day = day
                previous.attempts_at_acquire = attempts
                previous.reserved_output_tokens = reservation
                previous.released_at = None
            state.active_lease_id = previous.id
            return previous.id, nonce

    def reserve_pass(self, lease_id, nonce, *, expected_previous=None):
        # A continuation must atomically follow the first committed pass.
        # The ordinal survives steering, transport retries and API restarts.
        if expected_previous is not None and (type(expected_previous) is not int or expected_previous != 1):
            raise ValueError("A continuation requires the first committed pass")
        with self.transaction() as (db, state):
            lease = db.get(Lease, lease_id)
            if (state.recovery_required or state.active_lease_id != lease_id or lease is None
                    or lease.state != "active" or lease.ownership_token != nonce):
                raise limited(503, "generation_recovery_required", "Generation ownership could not be verified.", 5)
            self._remaining_time(lease, self.clock())
            if expected_previous is not None and lease.attempts != expected_previous:
                raise limited(409, "continuation_unavailable", "This request cannot start another continuation. Your request is retained.")
            if lease.attempts >= min(lease.max_passes, self.settings.copilot_max_generation_passes):
                raise limited(429, "turn_budget_exhausted", "This answer reached its generation limit. Your request is retained.", 60)
            lease.attempts += 1
            return lease.attempts

    def _release(self, db, state, lease):
        used = (lease.attempts - lease.attempts_at_acquire) * lease.tokens_per_pass
        if used < 0 or used > lease.reserved_output_tokens:
            raise unavailable()
        for scope in ("account:" + lease.owner_id, "global"):
            usage = self._usage(db, scope, lease.usage_day)
            if usage.reserved_output_tokens < lease.reserved_output_tokens:
                # Corrupt/ambiguous accounting never reopens model capacity.
                raise unavailable()
            usage.reserved_output_tokens -= lease.reserved_output_tokens
            usage.charged_output_tokens += used
        lease.reserved_output_tokens = 0
        lease.state = "closed"
        lease.released_at = datetime.fromtimestamp(self.clock(), timezone.utc)
        state.active_lease_id = None

    def release(self, lease_id, nonce):
        with self.transaction() as (db, state):
            lease = db.get(Lease, lease_id)
            if lease is None or lease.ownership_token != nonce:
                return False  # A stale cleanup handle cannot release a retry.
            if lease.state == "closed":
                return True
            if state.recovery_required:
                return False
            if state.active_lease_id != lease_id or lease.state != "active":
                raise unavailable()
            self._release(db, state, lease)
            return True

    def quarantine(self):
        with self.transaction() as (db, state):
            state.recovery_required = True
            if state.active_lease_id and (lease := db.get(Lease, state.active_lease_id)) is not None:
                lease.state = "quarantined"

    def reconcile_after_verified_provider_idle(self, expected_lease_id, *, confirmed_native_idle=False):
        """Operator-only primitive; no HTTP route and no inferred/TTL proof.

        The operator must first verify the exact native host/epoch is idle or
        stopped. This boolean is an explicit acknowledgement, not that proof.
        Deployment procedures must retain that evidence before invoking this.
        """
        if confirmed_native_idle is not True:
            raise ValueError("Exact native completion/idle evidence is required")
        with self.transaction() as (db, state):
            if state.active_lease_id != expected_lease_id:
                raise ValueError("Admission ownership changed; do not reconcile a different lease")
            if expected_lease_id is not None:
                lease = db.get(Lease, expected_lease_id)
                if lease is None:
                    raise unavailable()
                self._release(db, state, lease)
            state.recovery_required = False

    def capacity(self):
        try:
            with self.factory() as db:
                state = db.get(State, SLOT)
                active = int(state is not None and state.active_lease_id is not None)
                blocked = state is not None and state.recovery_required
                return {"scope": "database", "active": active, "limit": 1,
                    "available": int(not active and not blocked), "queue_depth": 0, "queue_limit": 0,
                    "recovery_required": bool(blocked), "request_timeout_seconds": self.settings.expensive_request_timeout_seconds}
        except SQLAlchemyError:
            return {"scope": "database", "active": 0, "limit": 1, "available": 0,
                "queue_depth": 0, "queue_limit": 0, "verification_unavailable": True,
                "request_timeout_seconds": self.settings.expensive_request_timeout_seconds}


def request_binding(owner, session_id, client_turn_id, fingerprint):
    # Length-prefixed JSON-like separators avoid user-controlled concatenation
    # ambiguities. The digest is never used for cross-account identity linking.
    values = [owner, session_id, client_turn_id or str(uuid4())]
    return hashlib.sha256("".join(f"{len(v)}:{v}" for v in values).encode()).hexdigest(), fingerprint

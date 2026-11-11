# Public signed-in Copilot candidate — durable limits

Prepared locally; **not activated, migrated into the original database or deployed**. Proposed defaults are safety-test values, not approved spend or a demonstrated public capacity. Keep public activation NO-GO until the release gate report passes. The website, model, tokenizer and generation settings remain independent of these controls.

## Candidate configuration

Use the existing website login and immutable website-to-Copilot mapping. No account is linked by a handle or email. The existing website policy already permits eligible signed-in accounts when its beta allowlist mode is off, and still honors its independent global feature flag/kill switch.

Website candidate settings (separate from API settings):

```dotenv
RORO_DJ_BETA_MODE=false
# Keep false until the entire candidate and intended host pass their gates.
RORO_DJ_COPILOT_ENABLED=false
```

API candidate settings:

```dotenv
RORODJ_COPILOT_PUBLIC_SIGNED_IN=true
RORODJ_BETA_WEBSITE_AUTH_REQUIRED=false
RORODJ_DURABLE_ADMISSION_ENABLED=true
RORODJ_GLOBAL_MAX_INFLIGHT=1
RORODJ_USER_MAX_INFLIGHT=1
RORODJ_USER_REQUESTS_PER_MINUTE=20
RORODJ_COPILOT_DAILY_REQUESTS=10
RORODJ_COPILOT_DAILY_OUTPUT_TOKENS=10000
RORODJ_COPILOT_GLOBAL_DAILY_REQUESTS=100
RORODJ_COPILOT_GLOBAL_DAILY_OUTPUT_TOKENS=50000
RORODJ_COPILOT_MAX_GENERATION_PASSES=4
RORODJ_COPILOT_OUTPUT_TOKENS_PER_PASS=500
RORODJ_EXPENSIVE_REQUEST_TIMEOUT_SECONDS=120
RORODJ_COPILOT_ENABLED=false
```

Retain existing secrets and exact private bridge/model addresses via the operator's protected configuration. Never place them in browser bundles. Do not use these snippets to replace a full existing environment. Both service switches must be explicitly enabled only after review. Public backend mode rejects native/legacy login, absent or allowlist-mismatched website proof, a missing request UUID, and a process-local-only admission controller.

## What is enforced

- One durable inference/work slot across controllers using the same database; immediate per-account/global busy response, no model waiting queue. The launch validator retains global and account concurrency one.
- A shared 60-second per-account burst ledger, daily logical-request counts, per-account output-token reservations and a global daily request/token stop. Busy, quota-rejected and ownership-denied requests do not consume a new admission quota. Cheap private routes also use the shared burst ledger.
- Up to four actual provider passes per logical request, shared across initial generation, correction, steering and explicit retries using the same request ID. The existing one-correction-per-candidate rule still applies. Up to four closed-request acquisitions are allowed so repeated preparation failures cannot reuse one request charge forever.
- Each pass reserves a conservative 500 output-token units. A request reserves its remaining pass budget before it starts; completed/failed/cancelled work refunds unused reservations only after provider cleanup. Attempted passes are charged at their full reserved units, even if fewer tokens arrive. These are **not measured tokens or monetary charges**. Input is separately bounded by existing message/context controls; this is not an assertion that output-unit quotas measure all inference cost.
- An accepted duplicate is reauthorized and replayed before model admission. It neither regenerates nor consumes daily request/token quota, even when the model is busy, but still consumes the shared account burst budget for its private reads and transport work. The proposed 20/minute burst includes cheap authenticated reads and avoids starving ordinary bootstrap/history requests; daily/global compute controls remain separate. Stop is exempt from that general burst while retaining authentication and ownership checks. A changed request under the same ID is a conflict. Retrying an unsuccessful logical request preserves its earlier pass count and does not reset its budget. A distinct compact retry is a new, normally charged request.
- The overall request deadline includes revisions and correction. Cancellation/timeout retains ownership during native drain/acknowledgement; drain cleanup may extend the logical deadline. A native completion failure quarantines the persistent slot **before** ordinary permit release.
- Async HTTP and cleanup paths join durable accounting work in workers, so a database lock wait does not freeze the event loop. Cancellation does not abandon an acquisition, reservation, release or quarantine transaction. This does not establish bounded HTTP/executor capacity or a latency guarantee under database contention; test that separately on the intended host.

Budgets reset by UTC day. Existing text/history is stored by the existing private repository, not in the accounting tables. The new tables contain immutable owner IDs, digests, counts, times and fencing nonces, with no prompts, replies, credentials or audio. A nonce prevents a stale cleanup handle from releasing a later retry.

## Migration and rollback

Migration `0008_durable_copilot_admission` is additive: four new tables and indexes plus an initial empty slot. It leaves account, password, identity, conversation, accepted-turn and audio rows unchanged. Run it only against the backed-up intended database during a separately authorized release. The current local/original database has not been migrated by this work. Isolated test migrations preserve old columns and rows and exercise concurrent SQLite startup.

Before release: obtain a consistent database/media/configuration backup; rehearse restoration in a separate location; drain current native work; turn off Copilot while retaining the website; migrate the intended database; verify old-user login, ownership and file access; verify `capacity.scope=database`; then run the reviewed staging acceptance suite. Keep the signed bridge, TLS/cookie/proxy and kill-switch tests separate from storage tests.

All API workers sharing the model **must use the same authoritative database** and matching pass policy. Local tests use separate SQLite connections/controllers on one Mac. Do not replicate the SQLite file into one copy per host or assume network-file locking is adequate. Multi-host use requires a truly shared supported database, driver and measured locking/outage tests; those are NOT RUN here. PostgreSQL query structure is prepared but not a PostgreSQL/replica capacity certification.

Application rollback must retain these tables and users/messages created after activation. Do not restore a stale database to roll back code. Do not re-enable an older process-local-only API while another API can use the model. Disable Copilot, drain/verify the exact native host, then choose a reviewed single-admission serving path. The migration deliberately refuses a destructive downgrade.

## Crash and uncertainty recovery

An API crash leaves its active durable slot occupied. Neither timeout, a healthy `/ready`, elapsed days nor an API restart automatically clears it. Database outage fails admission closed; there is no in-memory fallback. An ambiguous slot blocks new generations, preserving safety at the cost of availability.

Operator procedure:

1. Disable new Copilot access. Fence **every API worker/replica that could own or submit to this model**, normally by stopping only the verified owned API processes through the reviewed operator procedure. Disabling new access alone does not stop an already-reserved task. Do not reconcile while an old API task could still submit later.
2. Inspect the exact database slot and lease. Record the exact native host, process, epoch and control acknowledgement. Confirm all outstanding generations completed, or stop that exact owned inference process through its reviewed procedure. A momentary idle/health result is insufficient unless all old API owners are fenced. Keep the unchanged model running when terminal proof is available; a restart is not automatically required.
3. Reconcile only that inspected lease. `DurableAdmissionStore.reconcile_after_verified_provider_idle(expected_lease_id, confirmed_native_idle=True)` is an operator-only primitive with no public HTTP route. The boolean acknowledges **separately obtained evidence** and is not itself that proof. A wrong lease ID is refused. Never clear tables or globally reset usage to recover one lease.
4. Start fresh API controllers against the same authoritative database and reviewed policy; old controllers can retain their local fail-closed quarantine flag. Recheck readiness, ownership/privacy, quotas and one synthetic turn before re-enabling access. Retain the owner-fencing and native-terminal evidence with the recovery record.

## Verification boundaries

Synthetic tests cover concurrent controllers, restart and elapsed-time refusal, stale cleanup, correction/steering pass reservations, retry dedupe, daily/burst/global limits, database outage, acquisition cancellation, native-drain quarantine, owned accepted replay while busy, logout denial and public-policy shape/mode checks. Real native acknowledgement, intended-host database behavior, replica topology, physical devices, public capacity and approved spending remain separate release gates. No 5,000-chat or 40–50k-visitor claim is made.

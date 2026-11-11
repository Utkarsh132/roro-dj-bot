# Durable background delivery — 12 October 2026

PostgreSQL `JobRecord` is the sole authority for new jobs. App and worker never choose a driver based on Redis reachability. Redis remains available for cache/rate-limit/realtime features; existing BullMQ data is preserved and requires explicit inspection/draining during rollout.

## Acknowledgement and transactions

Payment and publishing receivers verify the original bounded signed UTF-8 bytes. The webhook row and processing job commit in one database transaction. Completed duplicates receive 200; unfinished deliveries receive 202 only after durable insertion. An insertion failure returns an error instead of acknowledging lost work. A newly verified provider redelivery revives a dead-letter processing row in the same transaction. Paid-order reconciliation uses bounded fifteen-minute recovery windows so a corrected order can resume after an exhausted earlier job. `INSERT ... ON CONFLICT DO NOTHING` avoids aborting PostgreSQL transactions on expected duplicates.

Email rows and delivery jobs commit together. Audio upload reservation/version and processing job commit together. Fulfilment writes licences/projects and durable notification/search outbox jobs in one transaction. Notification rows and optional email jobs commit together; realtime hints are emitted after a known commit boundary.

Background execution is at least once. External SMTP cannot be guaranteed exactly once after a crash between sending and recording success. Financial effects use transaction boundaries, conditional row claims and domain uniqueness; notification delivery may repeat after a partial fanout failure.

## Leases and recovery

Workers claim only immediately available capacity. Each attempt receives a random lease token, expiry and heartbeat. Completion/failure/reclaim updates compare ownership. A stale worker cannot overwrite a replacement attempt. Handlers receive lease checks, and audio verifies ownership immediately before finalizing references.

Webhook processing has an independent renewable lease. Failed or abandoned deliveries remain retryable. Successful payment settlement always resumes fulfilment, including when settlement was committed by an earlier attempt. Fulfilment conditionally claims an eligible order inside its transaction. Royalty instruction conditionally claims a distribution before modifying payout totals.

The worker schedules bounded `payments.reconcile` jobs once per minute using stable IDs. It finds pending/failed/expired-lease signed deliveries, captured PAID orders, and recorded payable royalty distributions. Historical webhooks lacking original signed bytes are not automatically reverified from JSON and require review.

`RORO_RECONCILIATION_ENABLED=0` disables the scheduler. This flag is deliberately set in the inspected local preview to preserve original financial rows until reviewed. Isolated synthetic drills verify reconciliation separately.

## Audio replacement

Track actions reserve an incremented `Track.audioVersion` and return queued status; FFmpeg runs on media workers. The previous usable audio remains available. Before attachment, the worker compares the reserved version and master reference under a conditional row update. An older job cannot replace newer audio. Stored derivative bytes are checked before READY. Failed attempts retain safe failure records and delete only their own new derivative.

## Rollout checks

1. Back up database, media, source and legacy queue inventory.
2. Apply additive lease/audio fields before starting new producers/workers.
3. Stop old workers gracefully; inspect pending/delayed/active BullMQ jobs without deleting them.
4. Drain legacy jobs explicitly, or migrate durable references under reviewed idempotency rules. Do not run both financial consumers blindly.
5. Start PostgreSQL workers with explicit concurrency and reconciliation disabled until original records are reviewed.
6. Verify injected settlement/fulfilment failure, partial royalty statement, two-worker races, stale completion, long-job renewal and queue insertion failure.
7. Enable reconciliation deliberately and monitor queue age, dead letters and paid unfinished orders. Invalid signatures/dead letters require alerts and review.

The local read-only inventory found no BullMQ waiting/paused/active/delayed/failed jobs and no existing JobRecord rows before the new worker started. This is a local snapshot, not production verification.

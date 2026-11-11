# Private beta audio-worker acceptance — 14 October 2026

This is local release-gate work, not permission to deploy or a production capacity claim. The user-confirmed website baseline is one vCPU, 2 GB RAM and 70 GB **total** disk. Actual free disk, physical memory units, bandwidth and production topology remain unverified. AI inference is excluded from this budget.

## What the previous failures establish

The original 13 and 14 October failed receipts remain unchanged. The second run began its observation while the TSX worker was still starting: its first samples had both audio jobs PENDING and a worker using its 0.30 CPU allocation. Its 60-second inspection cap expired with one job PENDING and one RUNNING. No decoder, storage or application-deadline cause was captured strongly enough to assign blame. The earlier run also had severe host pressure.

The old generator and repeated TSX inspection commands ran in the website's 0.35 CPU quota. That adds observer/startup interference to the result. The previous checks accepted waveform presence and metadata hashes rather than reading every stored byte and checking finite peaks. Neither failed experiment proves intrinsic audio capacity or a codec defect.

## Revised reproducible experiment

[`audio_worker_acceptance.py`](../../backend/scripts/audio_worker_acceptance.py) defaults to a no-network plan. Execution requires three exact cached SHA-256 image IDs, a local Unix Docker socket, enforceable Linux cgroup v2 limits/counters and a fresh internal network. It does not pull, build, publish a port, attach to existing volumes or import original accounts/files. All generated secrets are separate; payment is simulated, email is file capture, external provider keys are empty and financial reconciliation is disabled. Only the media queue is processed.

The website services retain the earlier allocations: web 0.35 CPU/640 MiB, worker 0.30/320, PostgreSQL 0.30/384 and Redis 0.05/96. These sum to one CPU and 1,440 MiB. A **separate** generator has 0.20 CPU/96 MiB with no application secret, volume, host port or external network. It is outside the service envelope but still shares the physical Docker host. Services cannot borrow each other's idle CPU. This is an allocated-budget approximation, not an actual one-core/2-GB VM, and its generator/host/proxy overhead does not establish production headroom.

The preflight samples active swap I/O for ten seconds, host load and available-memory pressure. It refuses the resource experiment if load exceeds 75% of logical CPUs, available memory is below 15%, or active swap I/O exceeds 5 MiB/s. These conservative observer thresholds are harness safety gates, not production SLOs. Historical swap allocation alone is not proof of current paging. A failed preflight creates no containers and must not be overridden to force a pass.

Stages are separate:

1. Empty database migrations and website readiness from the plain-Node external generator, then first/cold page requests. No application TSX service import is charged to the website quota to observe readiness.
2. A labelled warm-up sample, excluded from warmed results.
3. Worker strict-handler startup **and an observed completed durable JobRecord poll** before any media job is queued. A startup log alone does not prove readiness.
4. Warm browsing, then two actual queued jobs for a synthetic 320-second/61-MB stereo WAV. Native SQL observes queue rows instead of repeatedly loading TSX services in the website quota.
5. Exact stored preview bytes/size/SHA-256, 1,000 finite normalized waveform peaks and positive full duration, current-master provenance, ownership and original private-master SHA/bytes. Owner, guest and foreign-user asset-service predicates are checked; HTTP session/proxy privacy remains a separate staging gate.
6. An actual FFmpeg child is observed, then only the labelled disposable worker receives SIGKILL. It restarts against the same fresh durable queue. The normal **five-minute lease, thirty-second heartbeat and ten-second first backoff** remain unchanged. Success requires a later attempt and verified output.
7. An exact synthetic replacement master is temporarily renamed inside the fresh storage volume. Its failed job is observed; the same bytes are restored and the normal durable retry must complete.
8. An older reserved upload version begins real processing and an FFmpeg child is observed. Only that disposable worker is paused while the newer upload version is reserved, then it resumes. The old attempt must encounter its late-write fence and normal retry; the stale retry must finish without replacing the newer master/preview, and the current job must produce an intact derivative. This checks an in-flight stale writer rather than only a job skipped before processing starts.
9. Warm post-recovery browsing and exact-label cleanup. There are two synthetic accounts, five tracks, two stored master identities, six media jobs and 38 measured browse requests (maximum 20 per phase, two in flight, 4 RPS). Separate initial readiness is capped at 20 HTTP health probes/120 seconds, so the whole run makes at most 58 HTTP requests; actual readiness count is recorded. Queue observation is capped at 900 seconds across the workload/recovery sequence; migrations, readiness and finite readback overhead are recorded separately. Product deadlines are unchanged.

Resource evidence includes working-set samples, CPU quota/throttling counters, database connections/job states, Redis memory, OOM outcomes and host conditions. Queue waiting, final-attempt processing and total enqueue-to-finish time are calculated from actual timestamps. For a retried job, its final `startedAt` omits earlier processing time; the observations retain attempts and lease transitions. HTTP p50/p95 use the nearest-rank method and record their sample count and worst value; with ten requests, p95 equals the worst observation. A small sample provides descriptive timings, not p95 production guarantees.

An abrupt process/container kill bypasses the private scratch-directory `finally` cleanup. A Docker **restart** can retain that container's `/tmp`, whereas replacing its container removes the ephemeral scratch. The experiment records leftover directory count/allocated bytes after all recovery jobs settle. Do not infer automatic scratch recovery from correct durable-job retry. Monitor scratch/disk runway; replace a quiesced worker container or reconcile proven abandoned scratch under an explicit maintenance procedure. Never delete a scratch directory just because its age exceeds a timeout while a decoder may still own it. An ownership-aware janitor is a later hardening task if residual growth is observed.

### Conservative scratch recovery procedure (future authorised maintenance)

Record the worker's exact container/image identity and current JobRecord states. Verify that PostgreSQL, accepted media and mail use the intended persistent storage, and that `/tmp` is ephemeral worker scratch; do not assume this from a successful start. Stop the old worker gracefully, allow in-flight jobs to finish, and **inspect that exact old container's Running state is false**. A pause is not a stop. If a kill was needed, retain its lease/attempt records and let the normal expiry/backoff recover them; do not manually mark work successful or shorten its lease.

Only after the old worker is proved stopped, recreate the worker container from the reviewed immutable image with the same persistent volumes/database configuration. This removes its ephemeral layer; it must not remove the PostgreSQL/storage volumes or accepted records. Start one media worker, verify a real queue poll, and verify queue recovery plus stored preview/master integrity. Preserve the accepted data throughout. `restart` alone is insufficient for scratch reclamation. Do not mount `/tmp` as a small RAM filesystem to hide growth: configured uploads can approach 200 MiB, in addition to preview and decoder scratch, and that memory would compete with the 320-MiB worker budget. Do not reclaim storage tombstones or unknown remote writers through this scratch procedure.

## Commands

Run from the original project directory. Start with the plan and regression checks:

```sh
backend/.venv/bin/python backend/scripts/audio_worker_acceptance.py
backend/.venv/bin/python -m pytest -q backend/tests/test_small_server_fixture.py
node --check backend/scripts/small_server_fixture.mjs
node --check backend/scripts/small_server_generator.mjs
```

Inspect the **new beta build**, PostgreSQL and Redis cached image IDs; tags are accepted only for this read-only inventory, never for execution:

```sh
docker image inspect YOUR_REVIEWED_LOCAL_BETA_TAG postgres:16-alpine redis:7-alpine --format '{{.Id}}'
```

Pass the three resulting exact IDs to the following command. Choose a new output path so retained failures cannot be overwritten:

```sh
backend/.venv/bin/python backend/scripts/audio_worker_acceptance.py --execute-local \
  --app-image sha256:REVIEWED_BETA_IMAGE \
  --postgres-image sha256:CACHED_POSTGRES_IMAGE \
  --redis-image sha256:CACHED_REDIS_IMAGE \
  --output backend/evaluation/beta-readiness-audio-RUN_LABEL.json
```

The command exits nonzero for pressure refusal, incomplete outputs, terminal jobs, false ownership/hash/waveform assertions, request failures or incomplete cleanup. Do not replace a failure with a successful empty workload. A pre-beta image is a historical comparator, never proof for the final source. Record the actual image and source boundaries.

## Dedicated Linux acceptance still required

Before production enablement, use a fresh isolated Linux host/VM with one shared CPU and actual 2-GB memory limit, a representative synthetic catalogue and storage latency. Build elsewhere. Put the generator on a **different** machine connected only to the private staging network, with no production dependencies. Make web, worker, database, Redis, proxy, filesystem cache and monitoring compete under the one-core whole-host budget; the partitioned Docker approximation above does not prove that condition.

Repeat cold/warm browsing and the six-job consistency/recovery cases, then a bounded realistic arrival-rate soak. Record offered/achieved requests, first byte, p50/p95/worst, enqueue/claim/finish transitions, queue age/drain, actual codec peak RSS, memory pressure/OOM, CPU steal/throttling, whole-database connections, disk/inodes/WAL/scratch growth and generator saturation. Keep inference elsewhere. Gates include no owner/privacy/integrity failure, no stale output or READY-without-bytes, normal outage recovery, no OOM and queue/resource return to baseline; choose browse/audio SLOs from these measured results before expanding beta admission. No 40–50k visitor claim follows from this acceptance fixture.

Results and exact tested image are recorded in the dated release-gate report. Physical-phone audio/upload/microphone acceptance and actual staging domain/provider validation remain separate gates.

# RORO local implementation and staged capacity readiness — 12 October 2026

This is a preparation document, not a deployment or a capacity certification. No DigitalOcean change, public load test, paid infrastructure, purchase, model change or adapter promotion is authorized by this work. Keep the existing website identity, account IDs, passwords, private ownership, accepted conversation history, media and visual design.

## Evidence boundaries

- Update 13 October 2026: the owner supplied a 1 vCPU / 2 GB RAM / 70 GB disk baseline. Public code revision, server count, PostgreSQL/Redis/storage/CDN arrangement, free disk and inference location remain unverified. Hardware specifications alone do not establish capacity. See [small-server validation and future rollout](small-server-validation-2026-10-13.md).
- About 18–19k cumulative reach is not simultaneous sessions or peak requests/second.
- Current local inference allows one expensive request at a time and no waiting queue; this is separate from static-page capacity. Process-local admission does not coordinate multiple API replicas.
- Source fixes and isolated tests need the final full suite, rebuilt artifacts and browser acceptance. Source presence, HTTP 200 and desktop viewport screenshots do not prove physical iPhone/Android compatibility.
- Original hero encodes remain unchanged. Their approximately 1.14-MB, 720p/24-fps/ten-second H.264 characteristics alone do not prove they cause stuttering.

## Serving architecture without changing product identity

| Work | Serving placement | Privacy and consistency boundary |
| --- | --- | --- |
| Versioned fonts, scripts, public artwork, preview variants and decorative video | CDN/object storage | Never expose private original masters. Content-hashed public assets can use long immutable caching. |
| Public catalogue/detail data eligible for caching | Cached origin responses | Invalidate publication/visibility/price changes. Do not cache personalized HTML or cookies in shared responses. |
| Website accounts, checkout, publishing, permissions, private chat/history | Application replicas | Existing website sessions are the sole website identity. CSRF and per-user authorization remain necessary. |
| Private audio/downloads | Authorized byte gateway or a validated edge equivalent | Revalidate session, owner/entitlement, expiry, revocation and grant-use restrictions. Range seeks must not accidentally spend a new grant use. |
| Email, audio processing/waveform, rights documents, indexing, analytics and financial reconciliation | Durable outbox/queue plus bounded workers | Acknowledged work must survive restart. Lease ownership and idempotent finalization must survive duplicates and stale workers. |
| Copilot generation and correction | Protected inference service with separate admission | Model endpoint remains private. Accepted turn is saved exactly once; unaccepted candidates are never persisted. |

The staging website can use the prepared same-origin connector once its approved backend origin and bridge configuration are reviewed. An application hostname or signed request is not enough: configure exact trusted peers/origins, transport, secret rotation, replay/body checks and reverse website-session verification. Keep `/api/dj-bot` behind the website. Never make the local model port internet reachable. Root's connector implementation and tests are the authoritative record; this document does not claim its live deployment.

## Database and connection budget

1. Inventory every application replica, worker and auxiliary process that opens PostgreSQL connections. Set an explicit budget below the database's available connection ceiling, reserving capacity for migrations, monitoring and incident response.
2. Record pool acquisition time, timeouts, active/idle connections, transaction duration, locks, top query costs and returned-row counts before choosing pool or replica sizes.
3. Inspect real query plans for catalogue/search/price ordering, owner-scoped conversation pagination, session validation, notifications and queue claims. Use representative synthetic catalogue sizes rather than an almost-empty database.
4. Verify indexes match equality/owner filters and ordering. Substring search cannot be assumed efficient because other columns are indexed. Pagination must apply to the complete eligible catalogue; sorting a capped subset is not global price sorting.
5. Paginate or cursor large histories/events and prevent analytical jobs from loading their full historical input into memory. Preserve full stored history while returning bounded pages.
6. Keep metrics collection off the critical request path where it is not needed for an immediate transaction. Measure cache misses and backend fan-out per page, including database-backed navigation counts.
7. Introduce a connection proxy/pooler only after checking transaction/session semantics. Do not raise database `max_connections` blindly to accommodate more web instances.

## Durable background delivery and recovery

The queue can be a durable database outbox or a reviewed durable Redis-backed delivery system, but app and workers must agree on one explicit strategy. A persistent volume without persistence enabled is not queue durability. Observe queue age, lease renewals, retries, dead letters and completion count. Fault tests must cover enqueue failure, app crash after commit, worker crash during effects, expired leases, two-worker claims, missed acknowledgements and provider unavailability.

Payment acceptance requires more than webhook status: verify the recorded payment, order state, licence, entitlement/download grant, seller balance and reconciliation all agree. Unfinished recorded events must resume; completed duplicates must not repeat effects. Do not reuse real customer orders or send real provider requests for tests.

## Mobile/media completion gates

Local repairs add a seekable phone player above the website bottom tabs, stop and unload on close, preserve Field error semantics, bound decorative work to visible state, and keep the default Studio view free of the Three.js download. The copied fonts, banner assets and beat finder stay intact.

Actual physical-device acceptance remains required for:

- Current and one older supported iPhone Safari and Android Chrome; portrait/landscape, large text, VoiceOver/TalkBack and touch targets.
- Website signup/login/logout/recovery/account settings, catalogue/filter/sort/detail/cart/checkout, publishing/community/project flows, audio upload/playback/seek/download and interruption/resume.
- Copilot Send/Stop, correction buffering, source links, history restoration, nested iframe scrolling, keyboard-open composer and background/foreground transitions.
- Microphone permission granted/denied, unsupported speech recognition, secure-context scope and external-service failure. Voice dictation is not a maintained audio recording workflow.
- Phone M4A/AAC in analysis uses a bounded audio-only decoder. FFmpeg/ffprobe must exist on the target; missing tools fail safely with conversion guidance. Strict byte/duration/channel/rate limits remain. AAC can contain delay/padding; decoded evidence is labeled accordingly. Browser Studio codec support is separate from server decoding.
- Weak-connection uploads must retain progress and permit recovery without an unrestricted whole-file memory buffer. Verify resumed chunks/checksums/owner binding and abandoned-object cleanup with the implementation, not just a final 200 response.

## Reproducible video/effects investigation

Use the same device, browser, viewport, page state and recording window. Record cache state and connection conditions. Compare at least three paired repetitions:

1. Original video versus its existing still poster.
2. Decorative effects on/off while preserving page content and layout.
3. Studio simple view versus opt-in animated view with the same synthetic clip.
4. Each scene visible, scrolled out of view, hidden by another workspace tab and in a background browser tab.
5. Reduced-motion, normal motion, cold/warm cache and constrained connection.

Read `getVideoPlaybackQuality()` frame/drop counts, buffered ranges, stalls, request bytes and timing. Record main-thread long tasks, interaction/scroll delay, painting/compositing, CPU and memory. Browser frame counts and wall time alone cannot identify main-thread versus hardware decoding cost. No inference setting is changed for these comparisons.

Visibility fixes are justified by source-level unnecessary work: hero decoding previously continued offscreen; the mascot scheduled frames despite being hidden on phones; Studio invalidated a hidden scene; click effects could retain background work. These are lifecycle repairs, not proof of the cause of previously reported stutter. Additional re-encoding, bitrate/resolution changes, effect simplification or CDN selection require measurements. Preserve poster dimensions, fonts, colours and visual geometry.

## Workload definitions and staging stages

`backend/scripts/staging_capacity.py` emits deterministic stage plans without network activity. The optional `--execute-local` mode rejects every non-loopback origin, disallows redirects/environment proxies and limits execution to at most 20 requests, two concurrent transfers, four requests/second, a 30-second request schedule and 256 KiB observed response bodies. Its AI mode allows at most two sequential synthetic requests. These are smoke checks, not a scalable load generator.

The four profiles stay separate:

- **Browse:** page/static delivery with measured cache-hit ratios and think time. Include both cold-start bursts and warm-cache navigation.
- **Authenticated:** synthetic website-session/account/history reads with a realistic signed-in fraction, distinct identities and private cache rules.
- **Media:** full public-preview delivery and separately authorized private streaming/Range requests. Verify actual bytes/checksums and seeking, not just status. Quantify active transfers and bandwidth.
- **AI:** model generations, correction probability, deterministic application replies, arrival rate, response lengths, Stop and accepted-turn readback. Keep model concurrency separate from session counts.

Illustrative assumptions: one browsing request/session/minute; 10% continuously transferring media at 1 Mb/s; 0.5% using chat once/minute; 30-second AI slot occupation. These are editable workload assumptions, not measured user behaviour.

| Sessions | Browse requests/s | Active transfers | Uncached continuous media | Chat requests/s | Arithmetic AI occupied slots |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 16.7 | 100 | 0.1 Gb/s | 0.083 | 2.5 |
| 5,000 | 83.3 | 500 | 0.5 Gb/s | 0.417 | 12.5 |
| 10,000 | 166.7 | 1,000 | 1 Gb/s | 0.833 | 25 |
| 25,000 | 416.7 | 2,500 | 2.5 Gb/s | 2.083 | 62.5 |
| 50,000 | 833.3 | 5,000 | 5 Gb/s | 4.167 | 125 |

At a 15-second browse interval, request rates are four times these values. CDN edge hits can reduce origin requests but do not eliminate media delivery bandwidth. A cached ten-second loop need not download again on every repetition. No hardware recommendation follows solely from these calculations.

An executable separate `backend/scripts/isolated_staging_runner.py` now provides open-arrival HTTP workload scheduling for isolated staging. Default is still no-network planning. Execution requires `--execute-isolated-staging`, an operator-written0600 manifest outside the repository, an exact literalRFC1918/ULA origin (or explicitly declared loopback forward), independently declaredRPS/duration/concurrency/totalrequest budgets, disposable account fixtures and authorized workload paths. ValidatedHTTPS is required on privateIP origins; a trusted internalCA bundle may be supplied, but TLSverification cannot be disabled. DNS/public/link-local/reserved targets, redirects and environment proxies are denied.

The example `deployment/private-beta/isolation-manifest.example.json` intentionally has operator_authorized=false and placeholders. An operator must verify isolation and overwrite the protected copy's account/media fixtures and budgets before a later approved run. The current task executes no real staging run.

Example later execution from backend: `.venv/bin/python scripts/isolated_staging_runner.py --execute-isolated-staging --isolation-manifest /PROTECTED/isolated-manifest.json --base-url https://10.20.30.40 --profile browse --stage 1000 --duration 120 --rps 16.7 --concurrency 32 --output /PROTECTED/stage-browse.json`. The base must match the manifest exactly, and budgets must cover the request. Run authenticated/media/AI separately; AIglobalinflight is independent of browseconcurrency and session stage. Mediaactive transfers are independently capped and checksums validate bytes. Output aggregates observed latency, errors/status, throughput/bytes, generator-limited offers and attributable syntheticAI cleanupIDs without response text or cookies.

A singleHTTP generator does not emulate50k persistent rendered browsers, geographicCDN delivery or realtimeconnections. Plan stage labels do not instantiate that many accounts/connections. Populate representative syntheticaccount/catalogue data and use adequately provisioned distributed generators/realdevice/browser testing when needed. Report generator limitations rather than claiming targetcapacity from configuredsession numbers. Never remove the strictly cappedlocal-smoke protections or use publicproduction origins.

## Stage execution and proposed acceptance criteria

Before each stage, record application/build/model fingerprints, exact launch configuration, synthetic dataset/account inventory, DB/Redis/storage versions and limits, generators' capacity and time synchronization. Restore a known staging baseline. Disable real email/payments and public analytics. Stop automatically if data isolation or financial consistency fails.

- First run functional fault tests and a bounded local smoke.
- On adequately provisioned isolated staging, run each of 1k/5k/10k/25k/50k stages with a warm-up, 30-minute steady measurement and short agreed burst. Repeat the final candidate with at least a 60-minute soak and outage/recovery injection.
- Specify arrivals independently of response speed to avoid concealing overload. Report observed active users/transfers/requests, not merely configured virtual users.
- Separate the cache/CDN, authenticated origin, uploads/workers and AI envelopes before a combined workload.

Suggested gates, to be agreed against product needs rather than represented as measurements:

- Zero cross-user data exposure, post-revocation private notifications or wrongly authorized bytes.
- Zero lost acknowledged jobs and zero duplicate financial effects; all paid orders reconcile after injected recovery.
- Ordinary cached browsing p95 under 500 ms and authenticated origin p95 under 1 second, with explicit endpoint exceptions; unexpected error rate under 0.5%. Intentional overload rejections are separately counted.
- Mobile interaction p75 at or below 200 ms on the agreed device class, no control overlap/unreachable composer, and no repeated video stalls under the agreed connection profile.
- CPU/memory/connections remain within a predeclared safety budget (for example 70–75% sustained utilization), pool wait and queue age do not grow without bound, and metrics return near baseline after burst/recovery.
- AI has its own first-progress/completion latency, admission rejection, cancellation and correction-cost budgets derived from the unchanged model's measurements. Never use page latency as an AI acceptance target.
- Audio processing has a measured throughput and queue-wait target based on input sizes; worker lease renewals and conditional finalization remain correct under duplicate delivery.

## Rollout and rollback preparation

1. Privacy/authentication/payment recovery and durable job correctness are release blockers.
2. Upload admission/resume, lease/version safety and recovery follow before broad traffic expansion.
3. Mobile/device acceptance, measured effects/media optimization and synchronized website/embedded/standalone builds follow.
4. Verify protected public-domain Copilot routing on staging; install no public model endpoint.
5. Agree cache rules, media variants, pool budgets, worker/inference envelopes and operational alerts using measurements.
6. Approve a separate deployment with additive migrations, restore-tested backups, rollback-compatible application changes, health checks and gradual traffic increase. This local task performs none of that deployment.

Operational dashboards should show request/error/latency percentiles, active notification streams, DB pool waits/locks/slow queries, Redis state, queue age/leases/retries, payment reconciliation, upload failures/temporary objects, storage errors/bandwidth, AI occupancy/retries/Stop/persistence and browser playback errors. Log request IDs and categories, never credentials/reset tokens/full private conversations/sensitive media links.

Remaining blockers: live infrastructure verification, production-equivalent staging, public-domain end-to-end configuration review, physical-device testing, CDN/S3 delivery verification, complete paired rendering traces, agreed SLOs and adequately provisioned generator/inference budgets. No 40–50k concurrency claim is made.

The strict localAI smoke uses a deterministic musical calculation to prove authenticated transport/completion; it does not measure model generation throughput. The isolated stagingAI default/manifest instead uses an explicit synthetic creative lyric task, with independent admission cap and correction/accepted-history verification. Both runners send the exact origin required by websiteCSRF enforcement. Report these workload classes separately.

# RORO website and DJ Copilot — pre-live report

**17 October 2026 · local work only · release decision: HOLD**

The source candidate contains substantial repairs. The reported navigation/runtime error is now fixed and verified locally, and the latest dark/Studio UI, full website tests, type check, lint and production build passed their stated checks. The final packaged media workflow and current-image acceptance remain incomplete, so this is not release approval. Copilot also fails the requested **20-second maximum for a usable accepted answer**. A progress message, first token or successful HTTP response is not acceptance evidence.

No DigitalOcean connection, production migration, deployment, payment or email test was performed. The public website was left untouched. The repaired local library preview is [http://localhost:3000/app/library](http://localhost:3000/app/library), with Lyric Lab at [http://localhost:3000/lyrics](http://localhost:3000/lyrics). These are local development previews, not production-equivalent capacity evidence.

## What is implemented, and what remains

| Area | Current result | Evidence and required follow-up |
| --- | --- | --- |
| Website-authoritative login | Existing integration preserved. No additional login system or identity merging introduced. | Earlier local authentication/permission tests remain historical evidence. Recheck current packaged login, logout, expiry, recovery and cross-user isolation in a healthy isolated environment. |
| Private media and uploads | Existing ownership, authenticated Range delivery, bounded/resumable uploads, generation fencing and stored-file recovery repairs remain in source. | Final release fixture is **incomplete**. Migration preservation passed; an actual worker produced a synthetic derivative/waveform, and simulated payment reached fulfilment, but the complete resumed verification failed on a database connection timeout. This is not a release-level media pass. Browser playback/seek/download and denial after logout/expiry must pass with stored-byte readback. |
| Payments and background work | Durable/replayable processing, leases, idempotency and recovery repairs remain in source. Simulated providers only. | Earlier isolated tests passed at their stated revisions. Final package end-to-end completion, outage recovery and reconciliation still need a clean run. Real provider activation is a separate gate. |
| Copilot follow-up instructions | Implemented in the existing logical turn, with ordered/idempotent updates, acceptance fencing, cancellation cleanup and exactly-once persistence. | Actual-model browser test accepted the requested two bullets, saved one turn, and restored answer, instruction ledger and citations after refresh. Rejected generations were discarded. This is one synthetic case, not a broad semantic-quality certification. |
| Copilot Stop and draft recovery | Logical Stop/recovery verified in the browser. The rejected turn was not persisted. | The original request, acknowledged instruction and unsent note survived; no replacement generation started. The engine took **120.893 s** to finish the discarded generation. Fast engine cancellation remains unresolved. |
| Copilot latency | **FAIL** against the current 20-second goal. | Fresh answer: **49.349 s** from Send to server acceptance. Steered answer: **at least 61.305 s** from original provider start to acceptance; **58.662 s** after the update acknowledgement. The **8.865 s** replacement attempt excludes previous generation drain. Accepted browser paint was not independently instrumented. |
| Dark-only website | Implemented across the website and both maintained web Copilot clients. Light/system choices and visible theme controls removed; language controls retained. | Actual website browser checks found dark HTML/color scheme, black body and zero theme controls; search remained dark after refresh. Standalone and embedded builds passed. Existing stored light preferences are no longer read by these clients. |
| Studio view | One automatic animated view implemented, with automatic fallback for reduced motion, unavailable graphics and constrained devices. No simple/animated switch. | Actual browser: one 3D canvas appeared automatically on opening Studio, zero view-switch buttons, zero Studio canvases after switching to Chat. Screenshot saved. Existing renderer/visibility tests cover suspension paths; actual background-tab timing, loaded-audio playback and physical-device behavior were not reverified in this UI regression run. |
| Library/runtime component error | **FIXED locally; current release image still pending.** | A renderer trace located an undefined cloned element under the shared navigation's Tooltip. The server supplied its trigger across the RSC boundary. The link/tooltip pair now constructs its trigger in a small client component; authentication/count queries stay server-side. Library/search/lyrics render without the error, navigation works, tooltip descriptions resolve, and library/search refreshes pass. A cache restart/compatibility theme export alone did not fix the error. Temporary framework diagnostics were restored to their original hashes. |
| Feedback | Existing feedback page and account-menu/footer entry remain in source. | See the dated feedback report. Final release/browser submission and owner inbox acceptance need repeating alongside current account flows. |
| Mobile | Previous responsive and player repairs preserved. | Latest focused mobile/media tests passed. Desktop viewport testing is not physical-device approval. iPhone Air and Mi Pad 6 testing was deferred by the user; Safari/Android recording, uploads, seeking, keyboards and interruption behavior remain unverified. |
| Release export | Source candidate refreshed with current UI files and rebuilt embedded bundle. | Earlier image predates the latest dark/Studio changes. A final current image, complete runtime acceptance, final sanitized archive and hashes remain pending. Do not upload the working checkout or protected evaluation directories. |

## Test evidence and its limits

These runs cover different source revisions; their totals must not be added together.

| Verification | Result |
| --- | --- |
| Full current original backend suite, explicit `.venv/bin/python -m pytest -q` | **1,350 passed, 1 skipped, 59 warnings, 300.67 s**; isolated test database and fake/fallback providers. |
| Exported backend suite at its earlier revision | **1,334 passed, 1 skipped, 59 warnings, 46.61 s**. |
| Final exported optional model-control focused tests | **40 passed, 5.87 s**. The optional controller is **not activated** and simulated tests do not prove real-model cancellation. |
| Current original website suite after navigation/dark/Studio edits | **940 passed, 69 skipped**, 4.31 s Vitest duration. Final type check passed. Full lint: **0 errors, 23 warnings**; changed navigation files' targeted lint has no warnings. |
| Exported website suite before latest dark/Studio/navigation edits | **940 passed, 69 skipped**; earlier type check/lint passed at that revision. This is separate from the current original run above. |
| Latest focused website steering/mobile-media checks | **23 passed**; website type check passed before the small compatibility-export restoration. |
| Latest standalone and embedded client builds | **Passed**, 18.54 s and 41.73 s respectively. Existing large Scene3D chunk warning remains. |
| Latest Studio renderer check | **Passed**; see `backend/evaluation/dark-only-visualizer-check-2026-10-17.txt`. |
| Latest full website production build | **Passed**, 10.241 s wall time, with a 2,048 MiB Node old-space allowance on this Mac. This is not a build or throughput claim for the small production server. |
| Latest website browser regression | **Passed in stated scope:** library/search/lyrics rendering, navigation/description links, refresh, dark-only controls, Copilot connection and automatic/hidden Studio canvas. Earlier timeout/error attempts are retained. Loaded-audio, full release-fixture and physical-device gates remain separate. |
| Synthetic baseline migration/preservation rehearsal | **Passed**: original synthetic IDs, password hashes, financial fields and private WAV bytes survived pending migrations. |
| Complete exported runtime fixture | **Incomplete** following timeout. Intermediate successful worker/payment states are retained as evidence, not promoted to complete acceptance. |
| Refreshed source export scan | **Passed**: source parity/completeness and prohibited-file/credential-pattern checks; no generated build artifacts. This does not establish runtime acceptance or replace the scan's stated review limits. Final archive/hash delivery remains pending. |

Useful retained evidence in `backend/evaluation/`:

- `copilot-steering-backend-final-2026-10-17.txt`
- `copilot-steering-browser-2026-10-17.json` and `copilot-steering-restored-2026-10-17.jpg`
- `copilot-latency-20sec-baseline-2026-10-17.json` and `.jpg`
- `copilot-steering-stop-recovery-2026-10-17.json` and `.jpg`
- `copilot-steering-data-preservation-2026-10-17.json`
- `copilot-model-pause-restore-2026-10-17.json`
- `navigation-dark-studio-browser-2026-10-17.json`
- `navigation-runtime-checks-2026-10-17.json`
- `website-unit-tests-final-2026-10-17.txt`, `website-lint-final-2026-10-17.txt` and `website-build-final-2026-10-17.json`

The earlier Copilot screenshots prove their particular interactions. Fresh UI screenshots are `library-verified-2026-10-17.jpg` and `automatic-dark-studio-2026-10-17.jpg`; the latter shows Studio opening automatically with no view switch. Neither is a phone/media-playback or latency proof. No screenshot is fabricated or relabelled.

## Local machine and model exception

The Mac was initially heavily paging. Browser automation, fresh Next.js pages and local PostgreSQL connections timed out; even local Docker inventory timed out. After recovery, a fresh managed browser tab and local Webpack preview allowed the component failure to be reproduced, traced and fixed. The production build separately passed using the normal build command. The initial resource failures remain historical observations, not proof that video, Studio or model prefill alone caused the slowdown.

The preview restart initially omitted its explicit website beta-mode flag, while the API still required beta-mode session proof. Restoring that launch flag recovered Copilot connection without weakening the policy, changing grants or creating another login. This local restart configuration mistake is distinct from an expired/revoked user session; the frontend reported temporary unavailability and retained drafts.

The user explicitly approved temporarily stopping the local AI server and restoring its original serving invocation. The idle original process was stopped with no active generation, and replacement process **83043** was launched from the protected saved invocation: pinned base Gemma revision `549bd405037d98ba91de026f851569932fd73d3b`, no adapter, identical serving flags. Matching process arguments, HTTP health and pinned-model inventory were verified; the restoration obligation is complete. Process/cache state necessarily changed. Model inventory/HTTP health alone does not establish loaded readiness or a latency improvement. The optional acknowledged-control server was not enabled.

## Were original accounts, conversations and media preserved?

No account recreation, password reset, identity merge, production database replacement or uploaded-media replacement was performed. Affected source/report files were backed up in protected local evaluation directories. Consistent local SQLite backups preceded the earlier changes; release tests used separate disposable data and local services.

The read-only comparison against the pre-steering backup found **all six original user rows/password hashes, four website identity rows, 1,272 original messages with metadata and 57 accepted-turn rows unchanged**, with no baseline rows missing. One existing preview conversation's profile/version/update timestamp differed; that difference was recorded rather than overwritten or called byte-identical preservation. The original message content was unchanged. New synthetic test conversations and labelled release-check volumes are retained while verification is unfinished; cleanup must target only those exact owned records/resources.

This is evidence about the inspected local baseline. Current production data was not inspected and is not included in the release source.

## Deploy later without losing accounts or uploads

**Accounts and uploads can survive a code release if the existing production database, stored file bytes and authentication/storage configuration are retained. A source archive does not preserve them by itself.** The actual live storage paths and Compose project/volume names have not been verified, so guessed server commands would be unsafe.

1. **Finish local acceptance first.** Resolve the runtime error, complete fresh browser/media/account tests and generate a final scanned source archive with per-file and archive hashes. Keep Copilot disabled if its separate readiness gates remain unresolved.
2. **Inventory the live installation only after deployment is explicitly authorized.** Record the existing database, migration history, Compose project name, volume IDs or object bucket, upload directory, web/worker mounts, previous image, proxy and protected configuration. Preserve existing `.env` and signing/storage keys; never replace them with local development values.
3. **Back up the database and actual media separately.** A database dump contains references, not the uploaded audio/video bytes. Take consistent, private, off-host backups and record their checksums. Coordinate active uploads/jobs so database and media snapshots agree. Verify available space before making a backup on a 70 GB disk.
4. **Restore those backups into isolated staging and prove preservation.** Disable real payment/email/queue side effects. Compare immutable account IDs, password hashes, ownership, conversations, orders and media references; hash representative files. Test actual owner playback, seeking and download with two disposable accounts, including foreign/guest denial and logout/expiry. Do not accept HTTP 200 alone.
5. **Build the new image off the small server, for its verified architecture.** Apply only reviewed pending migrations after a successful preservation rehearsal. Use the production migration workflow; never reset, seed, replace the schema destructively or upload a local database over production. [Prisma migration guidance](https://www.prisma.io/docs/orm/migrations/applying-a-migration).
6. **Change code/images while retaining existing data mappings.** Web and worker must use the same persistent storage. Keep the actual Compose project identity and existing volumes; changing the project may select new empty resources. Do not run `docker compose down -v`, prune data volumes or remove the existing upload directory. [Docker persistent volumes](https://docs.docker.com/engine/storage/volumes/), [Compose project names](https://docs.docker.com/compose/how-tos/project-name/), [volume-removal warning](https://docs.docker.com/reference/cli/docker/compose/down/).
7. **Verify before reopening the affected features.** Check an existing account, old media, a new synthetic upload, worker output and persistence after restart. Verify stored bytes and browser behavior, financial idempotency, permissions and session revocation. Retain sanitized evidence and monitor errors, queue age, disk and memory.
8. **Roll back compatible code/images, keeping the current database and media.** Restoring an old database as an ordinary rollback can erase registrations, orders, chats and uploads created since the backup. A data restore requires a separate recovery decision and reconciliation of newer records.

Detailed prepared checklists are in `upload-ready/DEPLOYMENT.md`, `MIGRATIONS.md`, `BACKUP-RESTORE.md` and `ROLLBACK.md`. They are future procedures, not permission to contact or change DigitalOcean.

## Ordered next work

1. **Completed locally:** trace/fix the navigation runtime error; verify library/search/lyrics and dark/automatic-Studio UI; run current website tests, type check, lint and production build. Preserve these receipts and rebuild the release image with this source.
2. Complete final package image/fixture acceptance for accounts, feedback and stored audio, including logout/readback and failure recovery. The UI regression pass does not replace those broader runtime tests.
3. Measure cold/idle and warm Copilot turns on a host with memory headroom, with full Send→accepted-paint timing. The strongest current failure is **waiting for an obsolete generation to finish before a steered replacement starts**. The next concrete experiment is an isolated real-model trial of acknowledged cancellation with the same weights/settings; the optional controller needs that evidence before activation. This is separate from this approved pause/restore.
4. Complete physical iPhone Safari and Android-browser tests when the devices are connected. Keep device compatibility unverified until then.
5. Produce a final archive/hash manifest and complete staging backup/restore, migration, media and rollback rehearsals before requesting live deployment approval.

The current **1 vCPU / 2 GB RAM / 70 GB total disk** server is the planning baseline, not a capacity certificate. Free disk, live bandwidth, CPU/RAM use and deployed pool/worker competition are unverified. Build and inference should remain separate from this website budget. No 40–50k simultaneous-visitor test or claim was made. Static browsing, origin requests, media transfers, background jobs and AI generations need separate measured limits.

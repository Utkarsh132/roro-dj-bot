# Signed-in beta preparation — 11 November 2026

**Local preparation is complete. The beta has not been uploaded, deployed, publicly activated or verified on the intended server.** The release is suitable for the next private deployment rehearsal after the external gates below are resolved. This is a small signed-in beta with conservative limits, not a public-scale capacity approval.

## Deliverables

- Release folder: `/Users/utkarshrv/RORO DJ copy/upload-ready/rorodj-signed-in-beta-20261111-r1`
- Archive: `/Users/utkarshrv/RORO DJ copy/upload-ready/rorodj-signed-in-beta-20261111-r1-PREPARED.tar.gz` (approximately33MiB).
- SHA-256: `3c11b5c7d1bf2215c48445ce720394581bf330a3bbe50fde7e41a43c064b5b7a`. A separate `.sha256` file accompanies the archive.
- Source-parity/security/inventory verification passed:1,039 payload files;1,041 archive members including manifests. Every archive member was checked against the folder; no extraction was needed. Historical packages were preserved.
- Human-readable package summary: [LOCAL-ACCEPTANCE.md](upload-ready/rorodj-signed-in-beta-20261111-r1/LOCAL-ACCEPTANCE.md).
- Aggregate evidence: [checks](backend/evaluation/signed-in-beta-2026-11-11/checks.json), [actual browser](backend/evaluation/signed-in-beta-2026-11-11/local-acceptance.json), [HTTP permissions](backend/evaluation/signed-in-beta-2026-11-11/http-access.json), [exported Linux images](backend/evaluation/signed-in-beta-2026-11-11/exported-linux.json), [worker workflow](backend/evaluation/signed-in-beta-2026-11-11/exported-worker.json), [preservation](backend/evaluation/signed-in-beta-2026-11-11/preservation.json).

The folder contains current production sources, website-auth client assets, generated Prisma JS/WASM, runtime knowledge/pronunciation content, container definitions, matching app/worker version, FFmpeg dependencies, disabled environment examples, HTTPS/private-inference configuration, migration/backup/rollback instructions, checksums and sanitized evidence. It excludes local credentials/databases/uploads/test users/private captures, model weights/adapters/training, Mac environments/dependencies/caches, the standalone development login and demo/reset deployment entrypoints. Linux images were built locally from this export; the archive contains source/build definitions rather than a platform-assumed image tarball.

## Changes and verification status

| Area | Status and evidence |
|---|---|
| Website login and access | Existing website identity remains authoritative. Both synthetic eligible accounts entered without invitations, another registration or a second login. Immutable ownership and existing account restrictions/CSRF remain. Examples default Copilot off; activation requires valid authority/inference secrets. |
| Revocation and unavailable authority | Enabled-public configuration now fails closed; initial/corrective prefill and continuous output also recheck live authority. Controlled revoke/disable/outage tests cancel without saving. Temporary verification failure retains the same owner's draft and does not falsely log them out. |
| Privacy | Browser and isolated HTTP checks deny foreign history; foreign cancel/steer return404, anonymous/expired sessions401 and missing CSRF403. Expiring one newly created helper session left a different session usable. Exact accepted content/citation readback was checked, beyond response status. |
| Logout/private drafts | Owner epochs prevent old unmount cleanup repopulating a cleared draft. Browser logout/account switch and relogin showed no previous private draft. Controlled client cases cover unavailable verification versus true expiry. |
| Limits | Existing durable mechanisms:10requests/10000output units/account/day;100requests/50000units globally/day;1active generation,0queue;120-second logical budget; at most4passes×500units and1correction. Steering/cancellation retain charges. Actual API restart retained accounting. Quota exhaustion/races were verified in controlled tests. |
| Actual New/history/citations | Unseeded ordinary New succeeded. One cited answer and its Ableton source card restored after refresh, API restart and relogin. Every accepted request saved one user/assistant pair. |
| Active Stop | Visible provisional text plus authenticated native running/unconfirmed state preceded Stop. Same work then became stopped/confirmed; provisional text was removed, zero messages saved, slot/lease/reservations drained. This was an actual-model browser action, not just a mock. |
| Ordered instructions | Two mid-generation instructions remained in sequence. Obsolete native passes drained before replacement. Final answer had four numbered steps, one sentence each, and saved/restored exactly one pair. |
| Failure recovery | A real local API outage produced a recoverable request and retained draft, not logout. Recovery restored history and permitted subsequent successful requests. Provider-specific outages/recovery and exactly-once persistence are separate controlled tests; the model was not stopped to manufacture an outage. |
| Busy | Concurrent second tab received busy and could restore its request to the composer. It admitted no model work and saved no turn. |
| Beta notice/feedback | Notice matches existing design. Existing feedback form opens in a separate no-referrer tab with no conversation/audio/upload attached. The form explicitly tells users what they submit. Protected reviewer reads remain covered by tests; no live email was sent. |
| Emergency disable | Existing uncached DJ_COPILOT control disabled the isolated copilot while the website/feedback remained usable. Restoring it restored saved history. Active disable is covered by controlled tests; this actual browser toggle was performed while idle. |
| Operations | Synthetic PostgreSQL backup restored to a NEW target with exact row digests; storage bytes/SQLite/configuration restored. Populated-target overwrite refused. Four Caddy and two Compose configurations parsed. These are local preparation results, not actual production restore/TLS proof. |
| Exported runtime | Actual website/API Dockerfiles built on local Linux/ARM64. Runtime checks verified Prisma, fonts/content, FFmpeg/FFprobe and dependencies;633 installed website lock entries showed zero version drift or extra entries. No build AUTH_SECRET/DATABASE_URL/NEXT_PHASE leaked into runtime environment. |
| Exported worker | Same immutable website image applied shipped migrations to a fresh tmpfs PostgreSQL database, started strict worker with all15handlers and completed one analytics.aggregate job on attempt1. Expected PROFILE_VIEWS=1 was stored and lease cleared. All five containers/internal network removed. This verifies one positive workflow, not all15 workflows. |
| Exported audio/API | Network-disabled API initialized schema, returned health with the expected code fingerprint and disabled readiness503 without inference. Synthetic WAV analysis and M4A/AAC decoding passed under1CPU/768MiB. This does not certify phone recording or load capacity. |

## Test and build results

- Full backend: **2578passed,1intentional opt-in Docker skip,216warnings**;65.50s test/68.809s wall. Explicit copied-environment interpreter, fresh private database, no original services/model requests.
- Website unit suite: **1189passed,69PostgreSQL-integration cases skipped**. These skips are not passes; the new runtime migration/queue smoke above is separate evidence.
- Standalone development and embedded clients: types, auth/audio/evidence/notation/beta checks and production builds passed.56 focused Vitest cases; native website5verification suites passed. Standalone login is not shipped.
- Final Next production build6.851s; typecheck8.945s; lint8.358s with**0errors/18existing warnings**.
- Release/preservation checks17passed; private process-transition recovery checks6passed, independently reviewed. HTTP acceptance17passed.
- Earlier harness/path/heap/production-seed projection and smoke assumptions were retained in private receipts and corrected. No app assertions or authentication guards were weakened. The HTTP test client explicitly transported its own synthetic Secure cookies only to fixed HTTP loopback; this is not public HTTPS certification.

## Actual-model results and cost

Four logical requests consumed six native passes: three completed and three stopped, all terminal-confirmed. Three accepted turns produced six saved messages. One explicitly stopped request saved none. There were no corrective generations or truncated accepted answers in this short run. All leases closed, no output reservations remained; global charge4requests/3000units (A3requests/2500units; B1request/500units). Busy and API-outage attempts generated nothing. No counters were reset or extra owners introduced to bypass limits.

| Measurement | Result | Interpretation |
|---|---:|---|
| First cited answer, provider first content |26.986s|Native wait; browser useful-text latency was not formally timed in this case. |
| First cited answer, server attempt total |32.031s|Does not meet a general20/25second target. |
| Warm independent B answer, provider first content / server total |2.211s /9.782s|Different task/cache conditions; no causal speedup claim. |
| Ordered final revision, Send→first accepted text visible |28.247s|Includes initial discarded work and user update timing. |
| Latest update→first accepted final text |11.479s|Measured browser trace for this functional case only. |
| Final constrained generation buffer |10.249s|Requirements were validated before display. |
| Final validation / persistence |1.12ms /16.35ms|Outward completed-response timing, not the pre-persistence stored snapshot. |
| Correction cost |0s in this run|Zero retries; controlled tests cover corrective failure/recovery. |

Musical limitations survive: prior detector-filter clarity disagreement is unresolved; the new energy-crate answer over-associates BPM, rhythmic complexity and dynamic range with energy. Access/history tests do not certify that advice. Musical polish, full35-case latency testing, cache/throughput work and physical devices are explicitly deferred. No general latency or5,000-chat/40–50k-visitor capacity claim is made.

## Runtime identities and preservation

Reviewed API source/runtime fingerprint: `a7769746dea191fc`. Mac candidate website build: `FjgN4RQo_lGev2Ki81bU9`; independently rebuilt Linux website: `tTg6UjhYpvvZINsrYFGF8`. Exact Linux image IDs and package versions are in exported-linux.json. Website and worker use the same0.1.0 image identified by the new release tag/digest, not a guessed newest image.

The ordinary website retains its previous build `i32RqUjR4h3cBYf_trJHR` at http://localhost:3000. It was not replaced or signalled. The private candidate API/site are stopped. The normal API's original launch configuration is restored with reviewed source. The resident model process/epoch, pinned Gemma revision549bd405037d98ba91de026f851569932fd73d3b, no-adapter configuration and generation settings are unchanged.

Affected sources/records and original SQLite data were backed up first. Final original SQLite logical snapshots match exactly. Original website PostgreSQL/Redis/media were not accessed as test data or modified; a full byte-for-byte original-media inventory was not measured. The new two-account beta PostgreSQL database was backed up privately and removed, its Redis logical database is empty, and its Copilot database retired outside active runtime. All helper/browser sessions were revoked. Historical synthetic R7 fixtures were preserved. Private synthetic evidence/backups remain outside the release, as do screenshots. No commits, training collection, public services, DigitalOcean, production payments/email/storage/Redis or deployment were used.

## Remaining gates and limitations

1. **Compatible always-on private inference is not selected or verified.** MLX requires the documented compatible Apple Silicon/macOS runtime. The current Mac cannot serve while asleep/offline. Do not run it unchanged on the Linux website server.
2. **Actual production inventory/restore is pending.** Identify real database/migration versions, volume/bucket names, original secrets and current image identities. Fresh protected backups must restore successfully into a NEW isolated target before release. Local synthetic restore is not a substitute.
3. **Public HTTPS/private connectivity are pending.** Verify intended hostname/certificate, secure cookies, redirects, proxy trust, same-origin unbuffered stream, private API/inference authentication and active cancellation on the intended route. Generated/parsed configuration does not establish an external address.
4. **Actual architecture/resource budgets remain unknown.** Local ARM64 builds do not prove compatibility with an x86 server.1vCPU/2GB/70GB is a limit, not measured free disk or capacity. Build and inference stay elsewhere; separately budget API/audio/DB/Redis/workers and measure CPU/RAM/connections/disk/bandwidth/queue age under safe staging load.
5. **Runtime hardening needs host review.** Website image runs as node; API image currently has default root UID. Review UID, capabilities, writable paths and existing volume ownership before activation. Do not recursively change original data ownership without an inventory/rehearsal.
6. **Scope limits remain visible.** One active generation means simultaneous users may receive busy. Global100requests/day is intentional small-beta protection. Physical Safari/Chrome testing and every background handler workflow were not repeated. Live microphone/transcription and optional bounded continuation remain off. General musical accuracy and representative latency are unverified.

## Future deployment checklist — later authorization only

1. Inventory actual host architecture, current app/worker/proxy images, PostgreSQL/Redis, migration history and exact persistent media/database mounts. Preserve all existing AUTH_SECRET/password hashes/owner IDs and credentials.
2. Take fresh protected database, Copilot, media/object and configuration backups. Restore into a NEW isolated target; verify old/new account login, exact owner/history/source metadata and playable/seekable private media bytes. Do not overwrite production for this test.
3. Build matching app/worker and optional API off-server for the verified architecture from this release. Record immutable image digests/dependency versions and repeat the short isolated runtime checks. Rehearse least-privilege UID/volume permissions and resource budgets.
4. Verify the separate private inference service, matching snapshot/settings/control protocol, availability window, TLS/peer restrictions, health/readiness, streaming and same-generation cancellation with terminal ACK. No database/control/inference ports should be public.
5. Merge required fields into the existing protected production environment. Do not replace it with an example, copy a local database/upload folder, run demo seeds/reset, or delete/rename existing volumes. Keep Copilot disabled initially.
6. Review only genuinely pending Prisma/Alembic migrations and rehearse them on the restored copy. Prepare a compatible old-code rollback; never restore an older database over newer user work merely to roll code back.
7. In an explicitly authorized window, switch app and worker together, preserve database/media/proxy services and mounts, verify HTTPS plus two-owner login/history/citations/Stop/steering/outage/quota/private-media flows, then enable signed-in beta. Keep1active/0queue and conservative quotas; monitor error/latency/resource signals and independent disable.
8. If verification fails, disable Copilot, drain/ACK active work and roll compatible application/worker code back without replacing newer data. Unknown schema compatibility means keep the affected feature disabled and reconcile, not destructive rollback.

## Screenshots

Private synthetic-only captures are excluded from the upload package:

- [Restored cited answer](/Users/utkarshrv/.codex/local-evaluations/signed-in-beta-20261110/verified-beta-result.png)
- [Acknowledged stopped answer](/Users/utkarshrv/.codex/local-evaluations/signed-in-beta-20261110/A2-stopped.png)
- [Ordered accepted revision](/Users/utkarshrv/.codex/local-evaluations/signed-in-beta-20261110/A3-ordered-accepted.png)
- [Foreign-owner denial](/Users/utkarshrv/.codex/local-evaluations/signed-in-beta-20261110/B-foreign-denied.png)
- [Copilot disabled independently](/Users/utkarshrv/.codex/local-evaluations/signed-in-beta-20261110/copilot-disabled.png)
- [Feedback privacy notice](/Users/utkarshrv/.codex/local-evaluations/signed-in-beta-20261110/feedback.png)

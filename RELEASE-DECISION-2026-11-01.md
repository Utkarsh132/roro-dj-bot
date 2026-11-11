# RORO / Lyric Lab — current release report, 1 November 2026

**Verdict: NO-GO for public Copilot activation. Local implementation has advanced, but the full release-readiness goal is incomplete.** The existing public website was not contacted, changed or deployed. Local test passes do not certify production capacity, phone compatibility or complete chatbot quality.

This report supersedes the current-state statements in the [31 October assessment](RELEASE-DECISION-2026-10-31.md). Its historical failures and screenshots remain valid within their original scope. The latest evidence is the [1 November completion checkpoint](backend/evaluation/release-2026-11-01/bounded-completion-progress.json).

## What is completed

- Existing website authentication and immutable account mapping are retained; no second login system was introduced. Earlier real-browser checks with two disposable website accounts verified owner history/citations after refresh, denial to the other account and logout. Current controlled backend and PostgreSQL tests cover additional auth, expiry, unavailable-authority and ownership races.
- Title-count/per-title scoping, response validation, one corrective attempt, source selection and atomic accepted-turn saving have local regression evidence. Earlier actual title/revision checks are retained; representative checks still need repeating on the final candidate.
- Musical guidance now preserves bypass, zero gain-reduction and detector-audition conditions. Source provenance was updated earlier using Ableton documentation. The repaired guidance has controlled tests; actual-model quality acceptance is still open.
- One bounded continuation is implemented in the existing shared response runner. It retains the original task envelope, checks exact context fit, rechecks authorization/session version, uses durable single-tail ownership, validates the joined answer, allows the existing single correction and saves one accepted turn. Stop and acknowledged native cleanup remain required. It is **disabled in the restored preview** pending full application/browser acceptance.
- Standalone, embedded and native Copilot clients understand the continuation waiting stage. The updated client builds and a new website production build passed in a private copy. The running website's build was not replaced.
- Public signed-in eligibility and durable limits exist in the candidate and have controlled/earlier local actual evidence. They are not public activation or a concurrency promise. The restored preview retains its previous access configuration.

## Current verification results

| Check | Result and scope |
| --- | --- |
| Full backend | **2,299 passed, 1 skipped, 155 warnings; 48.51 s.** Frozen R6 source; controlled providers, not actual-model quality certification. |
| Standalone and embedded clients | Notation, evidence, auth and audio checks passed; both TypeScript/Vite builds passed. |
| Native Copilot client | All four source verification suites passed. |
| Website type check | PASS with a 3 GiB verification heap. The initial 1.5 GiB heap-exhaustion failure is retained. This setting is for compilation, not evidence that a 2 GB server can build or run the whole stack. |
| Website lint | PASS: **0 errors, 25 warnings**. Warnings include unused declarations and a navigation rule; none were silently removed or waived as a production proof. |
| Website unit suite | **1,166 passed, 69 skipped** in the normal run; 16.427 s command wall with one worker. |
| All 69 database cases | **69 passed separately** across six groups in a fresh local PostgreSQL container; 36.126 s wall. Auth/revocation/reset, Copilot policy, catalogue scope, feedback, payout concurrency and resumable-upload failure workflows were exercised. |
| Private production build | PASS: Next build **17.138 s**, build ID `4mqslSLCcIbxb_UsbIgvn`; saved-font embedded build 1.301 s. Measured CLI Node 26.10.0; no dependency install or upgrade. This is not an intended-host build verification. |
| Original-data readback | PASS: all **2,160 total rows across original Copilot tables**, plus the one legacy row, match pre-experiment schema/row digests after restoration. This is not a count of conversations. |

The first unit run in the private copy had 57 import-failed suites because that copy omitted the repository's `server-only` test stub; 405 tests ran. The exact stub and public content fixtures were copied, then the suite passed. Maintained application code, tests and assertions were not weakened. For the 69 PostgreSQL tests, only three private copies' exact port/database guards were changed to the new manifest-owned service, then restored. No original website database was the test target.

The PostgreSQL test container had a 0.5 CPU / 512 MiB cap. **Only PostgreSQL was constrained:** this is useful workflow evidence, not a 1-vCPU/2-GB whole-stack or traffic-capacity test. Its temporary schemas/files were removed, public table counts/sequences were unchanged, and zero users/sessions remained. A checked synthetic archive was retained privately; the exact owned container was removed.

## Real native-server experiment

A private serving-wrapper candidate was tested with the same model, settings and installed MLX sources. No site-packages were edited. The actual resident tokenizer matched five count cases, including a continuation envelope and Unicode/history input. Six request-boundary checks passed, including control authentication, browser-origin denial, stale epoch, changed cap and changed payload digest.

With the unchanged 500-token output allowance, the tested context boundary was 3,596 input tokens fitting and 3,597 exceeding the 4,096-token total. The actual engine rejected the over-budget marked request before generated content and acknowledged its failed terminal state. Normal unmarked streaming and marked streaming Stop also passed; the latter reached a confirmed native `stopped` state. These results verify the native count/transport boundary, not complete application continuation.

**Retained failure:** the first direct synthetic question, “What does tempo mean?”, produced 500 tokens and ended with `length`. Native completion was confirmed, but natural-stop completion failed. First raw provider content arrived at 656.859 ms; the request lasted 21.581 s. The harness label called it a short-answer trial, but the payload did not explicitly request a short answer. No retry replaced that sample. The remaining three predeclared native cases were run separately: a one-sentence compatibility reply completed, Stop completed safely, and over-context refusal completed safely. Native timings have **zero contribution** to the website latency gate.

The candidate wrapper was **not promoted**. It was stopped after a fresh native idle fence, and the exact baseline model wrapper, launch arguments and environment were restored. The original API was restored using current R6 source and its previous configuration, with continuation still off. This verifies a scoped local native-wrapper rollback; it is not a complete application/media/configuration or production rollback rehearsal.

## Open release gates, in priority order

| Priority | Gate | Status | Required next evidence |
| --- | --- | --- | --- |
| P0 | Complete answers and bounded recovery | **NOT RUN for actual R6 application**; historical long-task failures retained | Run the original broad task and declared held-outs through an isolated R6 API and real website. Check joined completeness/repetition, citations, correction, Stop/steering/expiry and exactly-once stored readback. Keep recovery disabled until this passes. |
| P0 | Musical correctness | **FAIL in last real website cohort** | Retest the repaired bypass/no-reduction/audition guidance and the detector replay; review full accepted answers, not just rule IDs. Human/domain review remains pending. |
| P0 | Reliable first useful accepted text within 25 s | **NOT RUN as the required complete matrix** | Complete all 35 declared cold/API-start/open/reload/idle/warm trials, with separate matched baseline and context seeds. Retain failures and aborted samples; no retry-until-fast. |
| P0 | Always-on Germany inference and private staging | **NOT RUN** | Select and approve compatible hosting and a private domain; budget remains deferred. Validate the unchanged runtime on that host before public activation. |
| P0 | Intended-host privacy/security/overload behavior | **NOT RUN** | Verify TLS, secure cookies, proxy streaming/timeouts, private control endpoints, durable shared limits, outages, monitoring and kill switch on approved isolated staging. Local passes do not extend to production. |
| P1 | Retained prompt-cache byte limit / memory | **FAIL: known insertion gap remains** | Perform the declared matched native comparison or verify and document an adequate operating mitigation. A retained-cache cap does not cap total process/KV/GPU memory. |
| P1 | Final-candidate browser regression | **NOT RUN** | Verify the newly built frontend and final backend together: waiting/Stop, errors/drafts, owner/foreign access, refresh, history, uploads and playback. Earlier R3/R4 passes remain scoped to those revisions. |
| P1 | Physical devices | **NOT RUN** | Actual iPhone Safari and Mi Pad Chrome checks: login, keyboard, Send/Stop, history, uploads/playback, EQ, rotation/backgrounding and interrupted connections. Mi Pad is tablet coverage; Android-phone coverage remains separate. |
| P1 | New versioned release package | **NOT RUN for final R6 candidate** | Freeze final sources, regenerate/package verified outputs, check exclusions/checksums/configuration and dependencies. The 29 October package remains immutable HOLD and is not the updated release. |
| P1 | Complete operational restore/rollback | **NOT RUN** | Rehearse database, conversation/media and configuration restoration together; verify migrations, existing-user access and code rollback without deleting post-release users/conversations. |
| P2 | Decorative/video/3D performance | **NOT PROVEN as a cause or repaired by this work** | Measure playback, offscreen work and Studio 3D separately on representative devices. Large bundle warnings alone do not establish stuttering cause. |
| Excluded | Live microphone recording | **EXCLUDED** | Keep disabled/unadvertised. File transcription has earlier scoped local evidence but remains optional/off in release configuration until host/device checks. |
| Excluded | 50 tokens/s and 2× throughput | **EXCLUDED** | Post-launch work. |
| Excluded | Production access, purchases, training and deployment | **EXCLUDED without separate authorization** | None performed. Training-data collection remains disabled; its opt-in/retention/withdrawal design still needs review before activation. |

Privacy, cancellation and durable accounting have extensive scoped passing evidence, including the new controlled continuation races. That does not close their final combined browser/staging gates. The initial release should allow eligible signed-in website users with conservative durable budgets and one global generation/zero model queue; 5,000 simultaneous generations and 40–50k visitor capacity have not been demonstrated. The stated 1-vCPU/2-GB/70-GB server is an infrastructure baseline, not a capacity result.

## What the response-time evidence really says

The last actual **website** quality cohort was 30 October: seven tasks, six accepted answers and one rejection after correction. Five tasks passed agent semantic review; one accepted bypass explanation failed review. Accepted text appeared in approximately **7.193–11.995 s**, including the semantic failure. Another task returned no accepted answer and failed at **43.821 s**. Its initial raw provider content took 31.202 s to arrive; later raw chunks were comparatively steady. No prefill/cache/paging cause was established.

Those observations are historical R4 evidence, not a current R6 speed guarantee. Today's tiny native requests bypass website preparation, proxying, answer validation and persistence. They cannot replace accepted end-to-end website measurements. The full final-candidate matrix remains **0/35**.

## Running local state and preservation

- Website: PID **13194**, existing build `i32RqUjR4h3cBYf_trJHR`; not restarted or overwritten.
- API: restored PID **70323**, current source `bbf943f8e0636791`, previous local configuration, bounded continuation **off**. Before this experiment the loaded source was R4 `6d30189c0867997d`; restoration deliberately loads current tested source.
- Inference: restored PID **66955**, baseline wrapper; Gemma revision `549bd405037d98ba91de026f851569932fd73d3b`, no adapter/draft, temperature 0.3, 500-token per-pass cap, prefill 512, cache entries 4 and one generation. The baseline process was restarted for the authorized local experiment; it was not retained under its old PID.
- The new production frontend build remains private. The [local preview](http://localhost:3000/lyrics) therefore combines the existing frontend build with the restored current API; it is not the final newly packaged candidate.
- Fresh consistent local database backups preceded the experiment. Final schema/row digests match exactly. Original website accounts, passwords, conversations and uploads were not replaced. No complete original-media rehash was performed, so byte-by-byte media verification is not claimed.
- Synthetic failures and evidence stay outside runtime knowledge/training and the release payload. No DigitalOcean, public website, production payment/email/storage/database or other production service was accessed.

## Practical next steps

1. Freeze the combined R5/R6 application candidate and run a predeclared real-model/browser quality and completion cohort against two fresh local website accounts. Keep model settings unchanged; do not patch prompts during a cohort.
2. Repair any demonstrated failures, rerun relevant controlled checks, then repeat a newly declared acceptance cohort while preserving the original failures. Do not enable continuation from native transport evidence alone.
3. Finish cache-memory mitigation and the full 35-case website latency workload. Separate busy responses from successful AI answers, and retain unmatched/aborted samples.
4. Complete device access, Germany hosting/staging and budget decisions; run only bounded authorized staging load tests. No purchases or network exposure are authorized by this report.
5. Build the final versioned release, rehearse full restore/rollback and verify deployment gates. Only then present an exact reviewable rollout for separate deployment authorization. Preserve live databases/media; never upload a local database, reset or demo seed as a deployment step.

Latest screenshots are **30 October synthetic browser evidence**, not screenshots of a new R6 browser pass: [citation restored after refresh](backend/evaluation/release-2026-10-30/r4-citation-restored-after-refresh.jpg), [retained bypass weakness](backend/evaluation/release-2026-10-30/r4-bypass-scope-weakness.jpg), [foreign-user denial](backend/evaluation/release-2026-10-30/r4-foreign-user-denied.jpg).

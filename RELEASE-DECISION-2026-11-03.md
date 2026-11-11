# Release decision — 3 November 2026

**NO-GO for public Copilot activation. Local implementation and verification continue.** The existing public website was not contacted or changed. No hosting was bought, no model settings changed, and no training or collection was enabled.

The main advance is actual browser evidence: the previously truncated broad walkthrough now completes, title-count follow-ups retain their rules, and an instruction delivered during real generation drains obsolete work, corrects the replacement and saves once. The same evaluation exposed several remaining musical failures. An acceptance flag is therefore not an accuracy certificate.

## Candidate and runtime

- Completed browser cohort: `r10-combined-20261103-42fdedb5e2601ed1`, private website build `LVqguqgX_XE5ixaMkys-o`, isolated HTTPS API and real local model. All 18 declared requests were attempted once; historical failures remain intact.
- New maintained repairs: source `44425069b2ce657f`, independently reviewed and tested with **2,494 backend passes, one intentional skip, 207 warnings**, 87.27 seconds. Their actual-model acceptance is pending a new frozen cohort. They were not applied during the R10 cohort.
- Normal local preview was restored: API source `42fdedb5e2601ed1`, unchanged baseline wrapper/model settings, continuation **off**. The existing website build `i32RqUjR4h3cBYf_trJHR` was preserved. On-disk repaired source and loaded preview source are deliberately distinguished until the next controlled transition.
- Model revision remains `549bd405037d98ba91de026f851569932fd73d3b`, without an adapter or draft model: temperature 0.3, 500 output tokens per pass, prefill 512, cache entry setting 4, CLI cache-byte setting 512 MiB, one generation, thinking disabled. The CLI byte setting is not proof of an enforced retained-cache insertion limit.
- Candidate limits: ten requests/10,000 output units per account/day; 100 requests/50,000 units globally/day; one global generation, zero model queue; 120-second persistent logical deadline; at most four 500-unit passes, one continuation and one correction. Steering shares that logical budget.
- The 4,096-token boundary includes 500 reserved output tokens. It is the marked application envelope, not the model's architectural context limit.

## Gate status

| Gate | Status | Evidence and limit |
|---|---|---|
| Existing website login and immutable ownership | PASS locally | Normal two-account sign-in/out; owner restoration, foreign-account denial. No replacement authentication system. |
| Broad answer completion | PASS for exposed R10 cases | Original eight-stage request completes with one tail and one atomic turn; twelve-part functional request also completes. Further representative acceptance is still required. |
| Title-count preservation | PASS locally | Three two-word titles become four with the other requirements retained; prior history is unchanged. |
| Early steering and bounded correction | PASS functionally | Actual first native pass proved before update; obsolete pass drains; three charged passes total; four six-word titles save once. Creative phrasing remains weak. |
| Stop during continuation/correction | NOT VERIFIED | Both windows ended before a qualified Stop action. Neither case is counted as a cancellation pass. Existing controlled-provider coverage remains separate. |
| Musical correctness | FAIL | R10 includes accepted false claims and repeated failed corrections; new source repairs need actual-model retesting. |
| Final website latency matrix | NOT RUN, 0/35 | All rows are explicitly recorded in the linked matrix artifact. No substitution with native or functional timing. |
| Cache/memory mitigation | OPEN | Insertion gap confirmed; matched mitigation not measured. A 38-second first-answer miss remains. |
| Durable accounting/exactly-once save | PASS for R10 workload | 18 requests, 25 native passes, 12,500 units, no remaining reservations/quarantine; prior leases preserved. Intended-host multiprocess proof remains open. |
| Browser refresh and citations | PASS locally | Steered answer survives refresh; walkthrough restores its selected source card; other owner sees no answer. |
| Physical iPhone Safari/Mi Pad Chrome | NOT RUN | Devices were deferred. Desktop narrow-viewport checks do not certify physical devices or Android phones. |
| Microphone/file transcription | EXCLUDED/OFF | No recording or transcription was enabled. Existing audio analysis remains separate. |
| Germany inference/private staging | NOT RUN | No approved host/domain/budget or provisioning. Local passes do not establish hosting compatibility or capacity. |
| Restore/rollback | PARTIAL PASS | New isolated conversation/citation/replay restore is compatible with R8 and R10 readers; full final website/media/config/login/migration rollback remains open. |
| New upload-ready release package | NOT CREATED | Final acceptance is required first. The 29 October HOLD package remains unchanged. |

## Actual browser results

Times are seconds from actual Send to surviving accepted text and complete visible answer. A dash means no accepted answer. Incorrect accepted text receives no useful-answer latency credit. These are functional/quality cases, not the formal latency matrix.

| Case | Application result | Text / complete | Content or functional review |
|---|---|---:|---|
| C01 original broad walkthrough | Accepted, one continuation | 5.56 / 46.97 | All eight stages; no repeated/restarted sections. Beginner precision advisories remain. |
| C02 original tempo question | Accepted | 6.47 / 17.01 | Correct definition; qualify tempo ranges and improve legacy source provenance. |
| C03 explicit short control | Accepted | 6.71 / 8.25 | Correct one-sentence answer; does not replace C02. |
| C04 three titles | Accepted | 17.64 / 17.69 | Three two-word railway titles, titles only, excluded token absent. |
| C05 count revision | Accepted | 6.77 / 6.77 | Four two-word titles; prior prefix and other rules retained. |
| M01 internal detector/main EQ/external key | Failed after one correction | — | Both candidates incorrectly deny indirect audible effects. Zero messages saved. |
| M02 bypassed compressor, Listen off | Accepted | 38.01 / 38.03 | Correct supplied condition; fails the 25-second latency target. |
| M03 external vocal key/filter/drum bus | Accepted | 7.83 / 7.83 | Correct path distinctions; does not mislabel broadband compression as multiband. |
| M04 buried vocal, one check | Accepted | 7.48 / 7.48 | One level experiment and fair full-mix comparison; redundant/generic wording remains. |
| M05 unrelated bypass/active compressor | Accepted, semantically wrong | 7.65 / 7.65 | False audible-path-unaffected claim escaped the old narrow guard. |
| M06 unchanged zero gain reduction | Accepted | 7.11 / 7.11 | Correct inference; counterfactual attack/release wording needs precision. |
| M07 enabled detector audition | Failed after one correction | — | Correct opening contradicted by later inaudibility denial; zero messages saved. |
| M08 sidechain Dry/Wet 50% | Accepted, semantically wrong | 6.66 / 6.66 | Incorrect exclusive vocal trigger; main and detector blends must stay distinct. |
| M09 unidentified HPF | Accepted, semantically wrong | 7.38 / 7.38 | Correct caution followed by an invalid bypass/GR routing test. |
| M10 intermittent masking/dynamic EQ | Accepted, partial | 7.19 / 7.19 | Missing vocal-trigger setup and explicit phrase/gap checks; unnecessary upload precondition. |
| C16 continuation Stop case | Accepted before qualified Stop | 4.58 / 37.64 | Actual Stop NOT ENTERED; no cancellation pass claimed. |
| C17 correction Stop case | Failed after one correction | — | Actual Stop NOT ENTERED; repeated title constraints fail, no save. |
| C18 early title update | Corrected and accepted once | 9.53 / 9.53 | Four six-word titles and ordered update persist; awkward phrasing. Empty owned UUID fallback used; normal new-conversation creation was not certified. |

[Machine-readable 18-case results](</Users/utkarshrv/RORO DJ copy/backend/evaluation/release-2026-11-03/r10-browser-results.json>) · [All 35 latency rows](</Users/utkarshrv/RORO DJ copy/backend/evaluation/release-2026-11-03/latency-matrix-status.json>)

## Repairs implemented after these failures

The new source extends the existing response contract, source cards and shared runner. It adds no authentication or orchestration system.

1. Catch the demonstrated unqualified “audible path remains unaffected” assertion while preserving directly-EQ and supplied bypass/zero-reduction distinctions.
2. Reject narrowly identified exclusive-external-trigger claims at a supplied intermediate Ableton Compressor sidechain blend. Unknown devices, host-only mentions and conditional/mixed-setting explanations are not promoted to hard findings.
3. Add verified source-card facts distinguishing the sidechain trigger blend from the main compressed/dry audio blend; update provenance to 3 November. Do not infer a mixing curve. The manufacturer documents the two controls separately. [Ableton Compressor manual](https://www.ableton.com/en/manual/live-audio-effect-reference/#compressor)
4. Keep enabled detector audition separate from normal output; qualify active compression versus the compressor's own bypass or sustained zero reduction. Device deactivation leaves its signal unprocessed. [Ableton device documentation](https://www.ableton.com/en/manual/working-with-instruments-and-effects/#device-title-bar)
5. Explain the requested vocal-triggered dynamic-EQ comparison without requiring an upload; check vocal phrases and gaps, tradeoffs and a downstream-trim fair comparison. Explicit definitions-only/no-experiment requests receive no diagnostic test sequence. [FabFilter dynamic EQ documentation](https://www.fabfilter.com/help/pro-q/using/dynamic-eq)
6. End ephemeral correction context with the specific repair instruction instead of the rejected candidate. No rejected text or synthetic repair instructions enter stored history; no pass or token budget was increased.

Independent review caught and corrected false rejections for endpoint examples, silent internal input, third-party devices hosted in Live and cross-sentence changed settings. Forty-four new regressions cover these demonstrated failures and boundaries. Passing them does not prove musical usefulness; human/domain review is still pending.

## Timing and memory findings

- C01's initial 500-token pass took 30.02 seconds; its one tail took 16.62 seconds. The 16.78-second browser paint gap coincides with deliberately withheld continuation text. Initial provider content gaps were below 74 ms and no browser long task was recorded. This is not evidence of a frontend rendering stall.
- M02 spent 34.60 seconds before provider first content, within 37.75 seconds of generation. Validation took 4.85 ms and persistence 39.22 ms. The main delay is upstream of provider first content; runtime scheduling, prefill and paging still need a matched diagnosis. The Mac had about 7.6 GiB swap in use in the nearby snapshot; that correlation is not a proven cause.
- C18 spent about 2.94 seconds draining obsolete work, 2.89 seconds generating the revised candidate and 3.17 seconds correcting it. Final validation/persistence were small; three 500-unit passes were charged.
- Retained prompt cache, active KV, allocator/GPU memory and process RSS remain distinct. The matched cache experiment or measured operating mitigation has not run. No cache hash guard or wired-memory limit was bypassed.

## Verification, preservation and limits

- Final repaired-backend suite: **2,494 passed / one skipped / 207 warnings**. The skip is an opt-in Docker integration. Warnings are retained Alembic configuration deprecations and synthetic-audio analysis warnings. Earlier failing runs remain recorded.
- Frontend source did not change in this repair. All 2,294 selected prior build artifacts were verified before R10; earlier standalone, embedded, native-client checks, website types/lint/build and 1,186 website unit passes remain dated evidence. All 69 PostgreSQL cases separately passed on 1 November. There was no new frontend build during these backend-only repairs.
- The first two focused launches omitted the dedicated startup test environment. They are not credited as isolated verification. Original database row snapshots still matched and the restored model received zero generation requests. The credited full runs use a fresh synthetic startup SQLite, fallback provider and unavailable loopback service destinations.
- Original Copilot and legacy database rows match the fresh pre-test snapshots. Existing website accounts, passwords, conversations and original media were not test targets or overwritten. No full original-media hash comparison is claimed.
- New restore supplement copies only one accepted synthetic conversation: one unusable website-only identity, one session, two messages and one replay record. Current and rollback repository readers return identical history/profile/citations/evidence/owner/replay. No usable password, auth session, other conversation or audio file is copied. This does not verify the full final operational restore.
- Desktop browser and narrow viewport evidence are separate from physical iPhone/tablet testing. Mobile media/keyboard/background behavior and intended-host recovery remain unverified.

## Ordered next milestones

1. Freeze the reviewed repaired source and run unchanged M01/M08 regressions through the actual website/model, retaining the same two accounts and ledger. Each account has one request left in its 3 November default budget. Do not reset counters or add owners to evade limits; later work must respect the next natural window or a separately declared evaluation protocol.
2. Retest all surviving musical failures, title correction and actual Stop during continuation/correction with a qualified live-work proof. Add independent full-answer review. Keep normal-preview continuation off until the combined acceptance gate passes.
3. Measure the cache/operating mitigation, then run the full declared 35-case website latency matrix, including its matched seeds, baseline and startup/idle/warm proof. No representative capacity or latency promise before that evidence exists.
4. Select compatible Germany inference and approved private staging, including budget, domain, runtime/streaming/Stop support, private controls and recovery ownership. The website's 1-vCPU/2-GB/70-GB baseline is not an inference host or proof of 5,000 chat generations/40–50k visitors.
5. Perform physical iPhone Safari and Mi Pad Chrome checks. Complete the combined website/API/media/configuration restore and rollback rehearsal. Only then create a new versioned package and make the final release decision.

## Future deployment checklist — preparation only

- Obtain separate explicit deployment authorization. Inventory the actual live code, configuration, database and media volumes without replacing them with local copies.
- Take consistent private database and media backups, manifest/checksum them, and prove an isolated restore with login, file ownership and conversation/citation readback.
- Review migrations against the actual deployed schema. Preserve accounts, password hashes, immutable mappings, conversations, media and post-backup writes; no reset, demo seed or volume deletion.
- Upload versioned code/static artifacts only. Exclude local databases/uploads, environment files/control keys, test accounts, private evaluation transcripts/audio, training material and caches.
- Verify trusted TLS, cookies, website-session trust, shared durable limits across intended workers, stream flush/timeouts, private inference/control endpoints, monitoring, bounded overload and the independent Copilot kill switch.
- Define abort criteria and code/config rollback that retain compatible persistent data. Do not restore a stale database over new accounts or messages. Re-enable Copilot only after owner/foreign access, upload/playback/seek, history, Stop and outage recovery pass on the intended host.

No production actions have been authorized or performed in this continuation. The release goal remains incomplete.

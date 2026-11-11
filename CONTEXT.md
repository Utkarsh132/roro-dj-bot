# roroDJ: Project Context

> Living document. Rewrite sections in place every prompt so they stay current. Do not just append.
> Paste or point the AI at this file at the start of every new session.
> Last updated: 2026-11-11, signed-in beta Git checkpoint pushed / sourcea776 (update #45)

## 1. How to maintain this file (instructions for the AI)
- After every user prompt, re-read this file and edit it so it reflects the latest state.
- Rewrite sections 3 to 10 in place. Replace outdated facts; do not stack new notes below old ones.
- Mark facts as VERIFIED (seen in a file or tool output) or UNVERIFIED (assumed or not checked).
- Keep the change log (section 12) to one line per update.
- Never invent details. If something was not inspected, say so.
- Never print secret values from `.env`.

## 2. Project summary
- roroDJ is a role-aware music copilot for DJs, singers, producers, and musicians. (VERIFIED, README)
- Workspace: `/Users/utkarshrv/RORO DJ copy`. Git was initialized and an initial snapshot commit was created with an explicit non-personal Codex workspace identity; the default human Git identity remains unset. (VERIFIED, Git output)
- Status: a runnable local prototype. The Gemma base model is not trained from scratch; five small LoRA adapters (`v1`–`v5-history`) and a smoke adapter have been trained. The app combines an LLM provider, deterministic theory router, local markdown RAG, optional live web search, technical audio analysis and a React browser studio. (VERIFIED, source and training artifacts)
- Product destination: Lyric Lab on roromusic.de; the website is already public per the user, while this work remains entirely local. Intended users make beats, lyrics or both. Voice/audio interaction, reference generation and deeper Studio control are longer-term goals, not implemented capabilities. (VERIFIED, user statements)
- Current beta scope: eligible existing website accounts with strict limits, private history and a visible beta notice; no invitation list. Musical polish and physical-device certification are deferred. (VERIFIED, latest user task)
- Heavy speech/audio features go behind separate adapters/workers; this project fine-tunes an existing model rather than training a foundation model from scratch. (VERIFIED, README)

## 3. Current scope and decision — 11 November 2026
- VERIFIED: latest user scope is PREPARATION ONLY for a small beta available to every eligible existing website account. This replaces invite-only access. No second login, new registration or manual account grants are required in the signed-in beta profile.
- VERIFIED: website authority, immutable owner mappings, restrictions, CSRF and fail-closed verification remain authoritative. Deployment examples default Copilot off. Public activation, DigitalOcean access, DNS changes, public tunnels and purchases are not authorized.
- VERIFIED: maintained API fingerprint `a7769746dea191fc`; isolated website production build `FjgN4RQo_lGev2Ki81bU9`. The ordinary website preview retains its older build; do not confuse it with the candidate. Candidate API was restarted once for durable readback; resident model was not restarted. Normal API configuration restored; original website/model identities preserved; candidate services stopped and active beta test authority removed.
- VERIFIED: new versioned source export is `upload-ready/rorodj-signed-in-beta-20261111-r1`. Export source parity and all1,041 archive members verified; current Linux/ARM64 website/API builds, offline API/audio checks and one positive exported worker workflow passed. Historical packages are preserved. Locally prepared does not mean externally available or verified on the intended host.

## 4. Architecture and conservative beta limits
- VERIFIED: retain existing website-auth proxy, shared response runner, private version-checked persistence, durable admission and existing feedback. Native website client and website-auth embedded client are production paths; the standalone development login client is excluded from export.
- VERIFIED: beta profile: one global active generation, zero model queue,120-second logical deadline, at most4passes×500output units, one correction and existing steering budgets. Optional bounded continuation and live recording/transcription remain off.
- VERIFIED: daily account quota10requests/10000output units; global100requests/50000units. Cancelled/steered passes retain established charges. Four actual admitted requests used6passes/3000units; all leases closed with zero reservations. Busy and unavailable requests did not generate or save a turn.
- VERIFIED: separate Linux website/API deployment and private compatible Apple Silicon inference are documented. A Linux container's localhost is not the Mac. No always-on inference host or intended-host capacity is verified.

## 5. Current implementation and checks
- VERIFIED: stronger enabled-public-beta configuration gates; disabled readiness does not probe inference; live website authority now also interrupts initial/corrective prefill and continuous output. Minimal private native lifecycle identifiers support cancellation proof without logging conversation text.
- VERIFIED: matching beta notice and private-safe feedback link; stale logout/account-change draft restoration is prevented with owner epochs. Temporary verification failure retains the same owner's draft while private operations fail closed.
- VERIFIED: full isolated backend2578passed/1intentional opt-in skip/216warnings; website unit1189passed/69Postgres-integration skips; client tests/types/builds and native5suites passed. Final Next build/types/lint passed, lint0errors/18warnings.
- VERIFIED:17release/preservation checks and6pure runtime-recovery checks passed. Synthetic Postgres backup restored to a NEW target with exact row digests; storage bytes, SQLite and configuration restored; populated-target overwrite refused. Four Caddy and two Compose configurations parsed locally. None proves production restore/public TLS.

## 6. Model, training and exclusions
- VERIFIED: pinned Gemma revision549bd405037d98ba91de026f851569932fd73d3b, no adapter; model weights, generation settings and resident native process unchanged during beta work. No training or conversation collection enabled.
- VERIFIED: latest user explicitly defers musical polish, fine-tuning/replacement, throughput/cache optimization, full35-case latency program and physical-device certification. Do not resume those earlier projects automatically.
- VERIFIED: microphone/transcription remain off. Studio and supported audio-file analysis are separate. No actual phone compatibility claim follows from desktop checks.

## 7. Short actual-model browser acceptance
- VERIFIED: two synthetic website accounts accessed without invitations through normal website login. Actual unseeded New, cited answer, refresh/source-card restoration, API restart, foreign-owner denial, logout/account-change draft clearing, busy-draft recovery, feedback link and independent emergency disable/recovery passed.
- VERIFIED: Stop clicked after provisional text and authenticated native state running/unconfirmed; same native work later stopped/confirmed, provisional text removed and zero messages saved. Two ordered mid-generation updates drained obsolete work, produced exactly four numbered steps, saved one pair and restored after refresh.
- VERIFIED:4logical admissions/6native passes;3completed/3stopped, all confirmed;3accepted turns/6saved messages, no corrections/truncated accepted answers. Provider outage/quota/race coverage is controlled; actual browser outage was a temporary API outage, not a stopped inference server.
- VERIFIED: first cited answer native first content26.986s/server attempt32.031s; warm owner-B first content2.211s/server attempt9.782s. Ordered revision first accepted visible28.247s from Send/11.479s after latest update; final generation buffered10.249s,validation1.12ms,persistence16.35ms. Unlike workloads do not establish a causal speedup or representative SLO.
- VERIFIED: musical weaknesses remain: earlier detector-filter clarity disagreement; new energy-crate advice over-associates BPM/complexity/dynamic range with energy. Functional access/persistence passes are not musical certification. No general20/25second guarantee or35-case pass.

## 8. Export and intended-host distinction
- VERIFIED: tested release snapshot pushed to public `Utkarsh132/roroDJ`, branch `codex/signed-in-beta-20261111`, commit `f9e5bdb8f60247aeb69fec4aa131df2b410bc12d`. Remote ref readback matches; default master unchanged. Release layout is website/copilot-api/inference/deployment, excluding old private local training/evaluation history. Local main/index/uncommitted application work and sealed archive preserved; no deployment/PR/tag. Git receipt/private backups remain outside repository.
- VERIFIED: export includes production sources, current client assets, generated Prisma JS/WASM, knowledge/pronunciation content, matching app/worker Docker definitions, FFmpeg dependencies, sanitized disabled examples, proxy/inference preparation, migration/backup/rollback instructions and aggregate evidence.
- VERIFIED: export excludes credentials, local DBs/uploads/test users/private captures, model weights/adapters/training, Mac node_modules/venvs/caches, standalone login and demo/reset deployment paths. Exported-source/image/archive checks must be read from the dated final receipt, not inferred from development tests.
- UNVERIFIED: actual server architecture, public-domain HTTPS, production secrets/connectivity, private inference availability, live inventory/backups and real-data isolated restore. External gates remain required before later authorized deployment.

## 9. Preservation and local isolation
- VERIFIED: affected files and original local SQLite databases backed up before changes. Exact original SQLite row guards remain; original website PostgreSQL/Redis/media were not used as fixtures or modified. Full original-media hashes were not measured.
- VERIFIED: candidate uses a separate newly named local Postgres database, isolated Copilot database, Redis logical database and storage with2synthetic accounts. Local simulated payment/file email only. Historical R7 fixture authority is not the production authority.
- VERIFIED: no DigitalOcean/public website/production DB/storage/Redis/payment/email access, deployment, provisioning, purchase or model change. Ordinary website process preserved. Private evidence stays outside the upload package; final cleanup/restoration is documented separately.

## 10. Next milestones
1. Local preparation complete: see `SIGNED-IN-BETA-PREPARATION-2026-11-11.md`, new source folder/archive/checksum and current Linux image/worker evidence. Proceed only to later authorized intended-host rehearsal; external gates remain open.
2. Obtain later deployment authorization and inventory actual production architecture/services/storage/configuration. Verify fresh protected backups through an isolated NEW-target restore.
3. Verify separate private compatible inference and intended-domain HTTPS/proxy/cookies/streaming/cancellation. Build application and matching worker off-server for verified architecture; preserve existing credentials/DB/media mounts.
4. Rehearse reviewed pending migrations and code-only rollback; run short intended-host two-owner acceptance before explicitly enabling signed-in beta. Start small: one active generation/zero queue and conservative quotas, with independent kill switch.
5. Keep deferred musical/latency/phone projects and capacity goals as known limits, not deployment or packaging prerequisites silently reintroduced into this preparation task.

## 11. Settled inputs and external gates
- Settled: all eligible signed-in website accounts, no invitations; small beta; Germany region; current website baseline1vCPU/2GB/70GB. No capacity proof or free-space claim for that server.
- Pending: intended server architecture, production inventory/backup restore, actual HTTPS/private connectivity, compatible inference host and its test-window availability, reviewed production secrets and actual launch approval.
- Deferred: host selection/budget research, physical iPhone/Android/tablet certification, full musical/35-case latency matrix, training/adapter changes and throughput/cache work.

## 12. Change log
- Update #45 (2026-11-11): pushed sanitized tested-release source snapshot to codex/signed-in-beta-20261111 on existing public roroDJ repository; verified commit/default-branch readback and preserved local development work and archive, with no deployment.
- Update #44 (2026-11-11): prepared all-signed-in beta with strict durable limits, live authority checks and private drafts; short actual browser acceptance passes; source export/archive/current Linux image and one positive worker workflow verified, original runtime/data safeguards restored; external deployment gates remain open.
- Update #43 (2026-11-07): source12eaf/counted correction and narrow guard/guidance repairs verified2549tests; R16M01reviewdisputed/M08pass21.33s; normalconfigrestored/originalrowspreserved; cache/actualStop/formal35stillpending, localHOLD/deferredexternalgatesretained.
- Update #42 (2026-11-03): completed18-caseR10actualbrowsercohort,retainedqualityfailures,verifiedboundedcompletion/titlefollowup/earlysteering/persistence/restore;implementedreviewedR11repairs2494tests;fullreleaseNO-GO,35matrix0/35.

- Update #1 (15:42): created the file from the session so far.
- Update #2 (15:50): rewrote after reading the full folder. Added machine specs, code map, training setup details, baseline eval results, and a revised plan.
- Update #3 (15:55): user constraint recorded: train only what the Mac can handle. Step 6 of next steps changed to a small, low-memory MLX-LM LoRA plan.
- Update #4 (15:50 on disk): dataset generated (579 train, 65 valid rows in backend/training/data). Created empty env backend/.venv-train. mlx-lm install FAILED: the tool sandbox cannot resolve pypi.org (no network). BLOCKER: user must run the install in their own Terminal: `cd backend && source .venv-train/bin/activate && pip install mlx-lm`. Then continue at the 50-iteration smoke test (step 6).
- Update #5 (15:54): user installed MLX-LM. Verified mlx 0.32.3 and mlx-lm 0.32.0. Ran the 50-iteration LoRA smoke test successfully, offline, using cached `unsloth/gemma-4-E4B-it-UD-MLX-4bit`; batch 1, rank 8, 8 layers, sequence length 512, 3.473M trainable parameters (0.047% of 7.463B). Adapter saved to `backend/training/adapters/smoke/` (13 MB). Validation loss: 5.841 at iteration 1 -> 1.048 at 25 -> 0.783 at 50. Training ran about 127-130 tokens/s. Memory free after 75 sec was 24%, so do not increase model size/settings. Next: decide whether to run a small longer training (around 200-300 iterations) or improve the dataset first; improving the dataset is recommended because it currently covers theory/tempo only.
- Update #6 (20:05): dataset rebuilt as v2 (686/86/86 + 62 hard test). Trained v1 adapter for 400 iters (val loss 5.555 -> 0.203, ~7 min). Added `training/base_loss.py` and `DAILY_LOG.md`. Next: evaluate v1 on test_hard and by chat.
- Update #7 (16:05, 2026-10-03): evaluated v1 on test_hard (base 5.3966, adapter 0.8223). Chat-behavior tests still pending.
- Update #8 (16:25, 2026-10-03): v1 chat test: good on refusal/clipping/set plan, wrong on exact theory lookups. Plan: route theory to `app.services.theory`; retrain with exhaustive theory data. Not done yet.
- Update #9 (18:45, 2026-10-03): added `app/services/theory_router.py` + tests; `chat_orchestrator.py` now answers theory questions with code (provider "theory") before calling the model. Full suite 43 passed. Backups: chat_orchestrator.py.bak. Code map: new file theory_router.py in app/services.
- Update #10 (19:15, 2026-10-03): dataset v3 (1444/181/181 + 74 hard, exhaustive chord and Camelot coverage, hard phrasings held out). v2 adapter trained 800 iters (`training/adapters/v2/`); test_hard loss base 5.2679 vs v2 0.7997. Added MLXProvider and moved theory check before web/knowledge. Chat tests of v2 still pending (must run in the user Terminal; the assistant sandbox has no Metal access). Backups: .bak2 files, data_v2_backup.
- Update #11 (19:25, 2026-10-03): v2 chat test: refusal passes; Camelot 8A, 9B/3A wrong; F# check right but garbled tail; set plan lost BPM detail vs v1. Decision: keep theory routed through code; pick the adapter only after both are run on the same prompts.
- Update #12 (19:40, 2026-10-03): fixed scale spelling in theory.py (standard letter-based spelling; Eb minor now has Cb; F# major has E#). New spelling tests; 88 tests pass. Dataset v3 and adapters v1/v2 contain the old spelling and must be rebuilt/retrained. Section 5 code map: theory.py now has spell_degree and a general pitch_class; new files theory_router.py, tests/test_theory_router.py, tests/test_theory_spelling.py, tests/test_mlx_provider.py.
- Update #13: dataset rebuilt with corrected spelling (58 answers changed). Adapter v3 training pending; v1/v2 were trained on the old spelling.
- Update #14: adapter v3 trained (800 iters, val loss 0.156; test_hard loss base 5.2480 vs v3 0.7763). Side-by-side chat comparison of v1/v2/v3 pending.
- Update #15: v1/v2/v3 compared on 10 prompts; v1 gives the best open-ended answers (studio advice, set plan, no invented gear); v2/v3 hallucinate products. Plan: serve v1 via mlx_lm.server + router for theory lookups.
- Update #16: MLX serving verified end to end with adapter v1 (model name sent: default_model). Start commands: terminal 1 `mlx_lm.server --model unsloth/gemma-4-E4B-it-UD-MLX-4bit --adapter-path training/adapters/v1 --port 8080`; terminal 2 `RORODJ_MODEL_PROVIDER=mlx RORODJ_MLX_URL=http://localhost:8080 .venv/bin/uvicorn app.main:app --port 8000`. Open issue: set-plan request got a clarifying question instead of a plan.
- Update #17 (2026-10-03): audited current source, docs, training artifacts and dashboard; recorded v4 (800 iterations, val loss 0.156, chat eval absent), exact train/valid/test prompt overlap (7/12/1), missing Git history, deployment/UI/evaluation gaps and prioritized next steps. No source code changed; `.env` and chat message text were not read.
- Update #18 (2026-10-03): added tagged dataset candidate (1,034/125/124 + 94 hard; zero prompt/concept overlap), pending-review challenge suite and MLX API capture runner; fixed chord-quality scope, structured set-plan context, retrieval citations/boundaries, audio uncertainty display, session restore, bounded/offloaded audio uploads, Compose persistence/Alembic and future-run provenance. Tightened ignores and created an initial snapshot commit with an explicit Codex workspace identity. MLX evaluation did not run because Metal is unavailable in the sandbox and the desktop is locked. No tests/builds run.

- Update #19 (2026-10-04): fixed KB footers, streaming, retrieval/context/session latency; trained v5-history; ran 200 API cases and recorded failures.
- Update #20 (2026-10-04): completed ten retries, reviewed 200 captures, compared 20 base cases, clarified lyric permissions and rechecked 12 cases; 119 tests passed; verified live memory/cancellation and found citation links lost on refresh.
- Update #21 (2026-10-04): synchronized project/setup/dashboard/evaluation/provenance docs, added ROADMAP.md and current daily entry; marked historical reports. Documentation only; no tests, training, runtime changes or implementation of planned fixes.

- Update #22 (2026-10-06): implemented citation migration/restore, guided policy, complete plans, source/date/tool boundaries and diagnostics; added reviewed-source collection and held-out workflows; compared base/v5 and rechecked base; 271 tests/build passed; retained creative failures and v5 experimental status.
- Update #23 (2026-10-07): implemented scoped response validation, one ephemeral correction, shared streaming/persistence, durable guided slots/progress and native SwiftUI integration; final 327 backend tests and web/native builds passed; verified iPhone/Catalyst sources/restore/Stop, retaining semantic failures and distinct runtime/probe evidence.

- Update #24 (2026-10-08): final acknowledgement-aware edit target and 328-test run recorded; separate final three-turn review retains ticket-image loss; current runtime/source snapshot, fresh browser refresh/Stop/zero-save proof and dated native handoff report completed; base settings unchanged.

- Update #25 (2026-10-08): tested 12 questions directly in the visible frontend, including role switches and follow-ups; refresh restored all answers and the source card; recorded nine satisfactory/two partial/one incorrect content judgments, wrong glass/pass reasoning and raw-LaTeX presentation; code/model/source settings unchanged.

- Update #26 (2026-10-08): implemented safe React/Swift notation, bounded licensed pronunciation evidence and compact first-diagnostic guidance; 368 backend tests/42 shared display cases/builds pass, fresh API/UI proofs preserve math/diagnostic failures and model settings.
- Update #27 (2026-10-08): implemented typed theory facts plus grounded explanations, one bounded correction/factual fallback and atomic evidence persistence; 595 tests/builds pass, additive migration preserves 1,106 messages, fresh web/native proofs retain semantic failures, and C/D requirements are documented only.

- Update #28 (2026-10-08): implemented bounded provider/page grounding and accepted-turn replay, retained base/settings and original live failures, fixed scoped line/full-plan/release-note/history routing, matched existing SwiftUI to web and verified real native transport; 747 backend tests/web/native builds pass, fresh visible UI remains pending on Mac unlock and physical access on authenticated HTTPS/signing.
- Update #29 (2026-10-08): resumed visible verification; Mac still locked, API fingerprint unchanged and preview HTTP 200. Corrected the full-suite evidence link; no application code, model settings, stored conversations or services changed.
- Update #30 (2026-10-09): after unlock, actual web/Simulator live sources/opening/restoration, matching calculations and no-save Stop verified; native source accessibility repaired and both builds passed, software-keyboard safe area/landscape/light captured, narrow web CSS passed with defective captures retained; larger-text/full VoiceOver and physical authenticated-device proof stay pending.

- Update #31 (2026-10-09): implemented invite-only Argon2id/opaque-session auth, shared web/Keychain native integration, transactional ownership/explicit legacy mapping, protected recovery and conservative limits; migration preserved 542/1228/35 baseline records with all legacy owners null. Provisional suite 793/48 retained as an earlier run; no model/training/promotion/public deployment/commit.
- Update #32 (2026-10-09): expanded auth/owner/save-boundary/rate regressions, fresh handoff 882/48 including the UTC-date check, real authenticated Swift transport/web sources, exact all-table isolated restore and live single-request capacity; frozen nine-transaction latency capture retains two duration fallbacks after one correction each. Signed Simulator Keychain login/relaunch recovers the retained unsigned failure; native calculation/no-save Stop/account isolation/expiry clearing pass; full VoiceOver/large-text workflows and physical HTTPS/signing/device acceptance remain separate.

- Update #33 (2026-10-10): prior local services were absent; restored the pinned base/settings on loopback with then-current model/API/frontend PIDs 8183/9016/8185 and unchanged API fingerprint. Fresh process/health/readiness/web checks and targeted native AX-observed outage/reconnect recovery are separate from retained 9 October tests, builds, latency and native UI acceptance; only API restarted for the controlled outage, no source, training, adapter promotion, commit or public deployment.

- Update #34 (2026-10-11): integrated existing website authentication, owned audio and refresh/Stop; 965/527 tests and builds pass, original data preserved after scoped cleanup; ranked open media/service/security/relevance issues recorded.

- Update #35 (2026-10-13): completed local audit repairs, 1,047/736+6 tests/builds, browser/media/recovery/Stop/isolation and preservation cleanup; retained model/settings, initial failures and device/staging/capacity limits.

- Update #36 (2026-10-14): completed local continuation, preserved websiteSSO/model/design/original data, added resumable/settlement/auth/payout/catalogue/parser repairs and bounded pool/packaging preparation. Browser proofs and exact preservation linked; unsuccessful resource experiments, device/staging and musical limits retained.

- Update #37 (2026-10-16): local first-reply work reduces prompt duplication and irrelevant retrieval, preserves source metadata and shared acceptance, and adds a narrow validated greeting path. Full backend: 1,268 passed/one skipped; final focused checks: 56 passed. Same pinned model/process/settings; original data preserved; nine synthetic conversations removed. Warm examples meet 10 seconds, but fresh browser replies took 28–41 seconds under heavy paging. No latency, release or capacity approval. Evidence: backend/evaluation/copilot-first-reply-report-2026-10-16.md.

- Update #37 (2026-10-17): traced/fixed navigation Tooltip runtime error, verified dark-only/automatic Studio and fresh website tests/type/lint/build, restored approved pinned-model invocation, refreshed release candidate and pre-live preservation report; production untouched and latency/runtime release gates remain open.

- Update #38 (2026-10-19): verified final local latency/Studio repair,1499backend/1035website passes,3builds, retained local controller and exact-fixture cleanup; latest30.447s full/21.844s raw first text still misses20seconds.

- Update #39 (2026-10-20): verified owned audio facts in0.241–2.919s,1577backend passes and exact-fixture preservation; latest ordinary first28.127s/full31.842s still fails20seconds.

- Update #40 (2026-10-20): humanready benchmark5accepted/21unexecuted; definite47.452s/26.781s misses,severepaging,exactcleanup18accounts/1953rows preserved; latestreport andnextisolatedhostexperiment.

- Update #41 (2026-10-20): localized7.47sdelivery/schedulingtailbeforebrowserparse; controlledsyntheticprobeverified200mslongtask/60events,0AIrequests; nextisolatedhostexperiment documented,20sgateunmet.

## 13. Historical latency handoff — 20 October 2026 (VERIFIED)

Use the [post-ready browser report](backend/evaluation/copilot-ready-browser-report-2026-10-20.md) and [sanitized receipt](backend/evaluation/first-useful-ready-browser-2026-10-20.json). Human ready was received; do not resume the obsolete waiting-for-ready loop. Five of26fixedcases submitted, fiveaccepted,21unexecuted afterseverepaging; titlesfirst47.452s/steps26.781s definitelymiss20s. Wholemedian26.901s/p95-max99.414s isnotfirst-usefuldistribution. Twoordinarypartial-textcases remaininconclusive;3answersacceptable/2partial semanticreview. No quiet-hostcertification or all-casepass.

All5ownedconversations/10messages/5ledgerturns content/citation/evidence matched; B404/guest401/no-store. All4nativegenerationscompletedconfirmed,0corrections/truncations. Freshbackups/exactcleanup preserve18originalaccountfingerprints and1953fresh-baselineSQLite rows;0changed/missing, originalmediauntouched. Originalbrowserauthsession restoredwithoutrevocation; fixturecookies/data removedandformerfixture401. Normalpreview3000/5173/model5066/API12603 retained, fingerprint64429bac71884a19. DatedPIDsarenotsafetargets. Noappsource/model/settings/process changes thistrial; current1577backendpasses and19Octoberfrontendchecksretain dates.

Latertransportcorrelationlocalizes7.47–7.48stailbeforebrowserparse,423.4mshandler→visibility. Twoisolatedsyntheticstreams/60events and200mspositivecontrolverified;0newmodel/SLOsamples. Newidlewindow14.179%CPUpassedbutnotfullmodelquietcertification. See [next experiment](backend/evaluation/copilot-isolated-inference-experiment-2026-10-20.md); no appcode/hostingchange.

Remaininggate: isolate unchangedmodeloncompatibleprivateinferencehost, thenfixed26-casequiet/warm/cold/bounded/correction/Stopacceptance. No more ambientthrashing toclaimquietsuccess. Earlieraudiofacts0.241–2.919s, failedcorrection18.013s andallpriorfailures retained; physicalphones/staging/independentmusicalreview/exportrefresh remainunverified. NoDigitalOcean/production/purchase/training/commit/deployment. Goalunmet; sourceexportstale/HOLD.


## 14. Historical approved prefill experiment — 21 October 2026

The user approved only local prompt-chunk testing from 512 to 256, retaining 256 only after full acceptance. Four identical-payload direct requests completed with stop/DONE/native acknowledgement. First provider text: 512 at 2.855 s fresh and 0.741 s warm; 256 at 2.775 s fresh and 0.168 s warm. These are provider timings, not browser acceptance or proof of a causal speed-up. Sample size, OS-cache order and output-length differences remain limitations.

Both browser preflights failed at 29.70% and 42.47% CPU; the second measured 79.39 MiB/s logical swap activity. All 26 browser cases remain unexecuted, with zero sends. Exact original controlled 512 argv/environment restored; new authenticated epoch ready and assets preserved. All 43 offline helper tests pass. This experiment edited no application source/bundle and initiated no website/API restart.

After fresh local backups, narrow fixture cleanup preserved 18 original website credential/email fingerprints and all 1,966 original SQLite rows. Of these, 1,965 match exactly and one has a normal auth-expiry renewal verified against website authority. No missing or unexplained changed rows. Both test accounts/flags/sessions and their bridge mapping were removed; former accounts receive 401/no-store. Original browser cookies restored and preview connected. Stored media untouched.

Final API fingerprint ef796cf8570d0173 and process differ from the earlier handoff. Do not use stale controller api_pid 12603 as a signal target. Existing work was preserved; no controlled current website comparison is claimed. See the [execution report](backend/evaluation/copilot-prefill-experiment-2026-10-21.md) and [receipt](backend/evaluation/first-useful-prefill-experiment-2026-10-21.json).

The 20-second target remains unmet/unverified; release export stale/HOLD. No separate compatible Mac is available. No DigitalOcean, production service, purchase, training, commit or deployment. Original 512 retained; next gate is stable inference and the fixed browser acceptance set.

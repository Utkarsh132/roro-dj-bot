# Lyric Lab roadmap

Updated 10 October 2026. Implementation status is separated from remaining release acceptance work.

On 10 October, all prior local services were absent. The loopback model/API/frontend were relaunched under `private-beta-resumed-20261010` with unchanged pinned model/settings (current model/API/frontend PIDs 8183/9016/8185; API fingerprint `0c515d6993731fde`). Fresh health/readiness/model inventory/web checks passed with active 0/available 1/queue 0; [recovery evidence](backend/evaluation/private-beta-resumed-runtime-2026-10-10.json) is distinct from 9 October acceptance. Tests, builds, latency measurements and the full native UI acceptance set were not rerun. Only the API was restarted for the targeted native outage/reconnect check (initial PID 8184 → current 9016); model/frontend remained running.

On 10 October, recovered Device Hub controls verified native sign-in/owned history, the idle-API outage error “Could not connect to the server.” and recovery after tapping “Connect and check sign-in”: the same 10-second answer and expanded verified calculation returned. This is actual accessibility-control observation; screenshot capture remained blank, so no new visual, VoiceOver or physical-device acceptance is claimed. [native reconnect accessibility evidence](backend/evaluation/private-beta-native-reconnect-ax-2026-10-10.txt).

## Private-beta foundation — 9 October

Implemented invite-only Argon2id accounts, opaque expiring/revocable sessions, shared React/SwiftUI sign-in/owned history and account-safe clearing. Web uses cookie/CSRF; native uses endpoint/user-scoped Keychain. Every private route and repository acceptance/replay/version path enforces the validated owner. Migration 0005 preserved all original columns of 542 conversations/1,228 messages/35 accepted turns; legacy history stays unowned until explicit reviewed admin mapping. Local account recovery, consistent protected backup and isolated all-table restore verification are available.

One process admits one chat/audio request globally and per user, queue zero, with conservative rates/body/decode/deadline limits and cheap provider readiness. Live checks verified same-user overlap 429/other-user 503, cancellation without saved messages and recovery/replay. The 9 October backend handoff was 882 passed/48 warnings/21.31 s, including the UTC-date regression. Web and standard ad-hoc signed native recovery builds pass; actual Swift APIClient auth/replay and web owned-source refresh, waiting/Stop and account/foreign-URL isolation pass as observed. Signed Simulator Keychain login/same-namespace relaunch and shared-source restoration pass; direct calculation/no-save Stop/account isolation/controlled expiry clearing also pass. Web refresh restores the native-created owned calculation identically; native expiry relaunch remains on clear sign-in. Native outage/reconnect was pending at that 9 October checkpoint; the targeted 10 October AX-observed recovery above supplies narrow new evidence. Catalyst Keychain runtime and full accessibility remain separate gates. The unsigned Keychain failure is retained. [Private-beta report](backend/evaluation/private-beta-foundation-2026-10-09.md), [SECURITY](SECURITY.md) and [NEXT_STAGES](backend/NEXT_STAGES.md) describe evidence and remaining gates. Trusted HTTPS examples are inactive; no physical iPhone/team/approved reachable endpoint is configured. Model/base/settings and V5 status are unchanged; no training, commit or public deployment.

The [controlled frozen-runtime experiment](backend/evaluation/private-beta-latency-analysis-2026-10-09.md) completed nine transactions, including two failed requested explanations that used one correction before verified-facts fallback. Direct calculation completed in 0.159 s; explanations took 93.520/70.031 s. Generation dominates measured cost; cached prompts improve first-provider-content time but variable decoding still causes long buffered waits. Isolated restore matched every table/column at 557 conversations/1,252 messages/47 turns and preserved every original 542/1,228/35 record unchanged/unowned.

## Live retrieval/native milestone — 8 October

Implemented replaceable backend search, fetched-page evidence with distinct dates/provenance, bounded public caching/dedup/rate controls, scoped citation checks and one correction. Default DDGS/duckduckgo has observed successes and intermittent empty discovery; Brave requires credentials/verified rights and remains unverified live. Optional accepted-turn UUIDs provide atomic replay without duplicate saved turns; this is separate from authentication or cross-device account sync. The existing SwiftUI app now shares web assets/fonts/tokens/components and the same backend sources/calculations; real native transport, replay, restoration and cancellation pass. Final 747 backend tests and web/native builds pass.

After unlock on 9 October, actual web/Simulator UI verifies a shared dated Ableton answer, safe publisher opening, refreshed/relaunched sources, identical Eb minor chord tones and 10-second duration with two calculation records, and both buffered Stop flows without added stored turns. A native source accessibility hierarchy repair, new builds, software-keyboard safe area and landscape/light states are verified. Larger-text/full VoiceOver remain pending; actual 402×874 web CSS/DOM has no horizontal overflow, but narrow captures have scaling/clipping defects and are not visual mobile proof. Physical iPhone testing needs owned authenticated sessions, reachable trusted HTTPS and signing. [Current UI report](backend/evaluation/live-ios-ui-2026-10-09.md), [8 October implementation report](backend/evaluation/live-ios-quality-2026-10-08.md), [provider provenance](backend/SEARCH_PROVIDERS.md), [design reference](design/DESIGN.md). Model/source entailment and musical usefulness remain reviewed dimensions; no training/adapter promotion/public deployment occurred.

## Direction and completed foundation

The intended destination is **Lyric Lab on roromusic.de**, serving beat makers, lyric writers and people doing both. The longer-term vision includes music history/news, voice interaction, audio feedback, reference generation and deeper Studio control. Website integration is not yet verified; the current Studio is browser playback/EQ.

Completed: streamed chat, session restore, role/profile context, supported deterministic theory, supplied Studio reporting, structured set context, local retrieval/citations, bounded audio analysis, Git/Alembic/Compose/provenance groundwork, v5 training and recorded API/live evaluations. The response-quality layer and native SwiftUI client share the existing API/profile storage; combined theory now adds typed computed evidence and grounded explanations through that same runner.

Pinned base Gemma without an adapter remains the local preview choice; v5 is experimental and generation settings are unchanged. See [current grounding verification](backend/evaluation/grounding-quality-2026-10-08.md) for timings/failures, [earlier craft verification](backend/evaluation/craft-quality-2026-10-08.md), [earlier handoff](backend/evaluation/test-results-2026-10-08.md) for response-quality/native evidence, and [6 October results](backend/evaluation/test-results-2026-10-06.md) for the historical frozen base/v5 comparison.

## Stage 1: current workflow repairs

| Priority | Work | Completion criterion |
|---|---|---|
| 1 | Response acceptance and citations | Scoped measurable constraints, one correction, failed candidates unsaved/undisplayed, accepted grouped web/KB markers and metadata preserved |
| 2 | Guided chat | Durable questions/facts beyond 20 messages, direct-task overrides, retained draft/revision permission and known genre/tempo |
| 3 | Production accuracy and tool honesty | Reviewed compression/mono/level-matching cases are correct; no invented MIDI import, DAW inspection or direct listening |
| 4 | Current information | A dated official article supports each current claim; failed verification is explained honestly |
| 5 | Reliability and speed | Failures have private diagnostics, cancellation saves no partial turn, short/long first-text and completion latency are measured |

Implemented: citation persistence/migration, scoped exact/maximum count and output-only/exclusion validation, shared streaming/non-streaming acceptance, one ephemeral correction, typed constraint failures, version-checked atomic turn persistence, stage progress/Stop, durable guided slots/facts, complete deterministic four-phase plans, unsupported-listening boundaries and official-page date checks. Guided state is backward-compatible profile JSON and needed no migration.

Historical 7 October regression suite: 328 passed/27 warnings; frontend build passed with the existing large 3D chunk warning. The 32-turn 7 October captures include one retained title failure after correction and 31 accepted answers. Final non-streaming probes after restart are separate: the title failure remains controlled after one retry, critique is accepted, and an impossible three-word deterministic plan is rejected without model repair. Acceptance establishes deterministic bounds and persistence behavior; accent/rhyme, syllable counting and compression/mono/kick-bass semantic weaknesses remain. Captures preserve distinct runtime fingerprints and separate application, ordinary streaming and buffered timing.

The historical 7 October API used `base-quality-handoff-20261007`, fingerprint `fdfa3931952ab008`. Late rules distinguish title feedback from new-title requests, mark background title counts advisory, expose advisory pronoun evidence and name the specific failed constraint. The final target check also skips acknowledgements after a draft; three fresh turns verified draft/Thanks/shorter revision on the final runtime, while the ticket image still disappeared. The earlier captures retain their original code/model-process provenance and are not relabelled as results of this final runtime.

Relevant craft guidance now survives lyric retrieval while unrelated exercises are excluded. Compact task guidance addresses pronunciation/accent, stress/syllable/melody distinctions, critique tradeoffs and reversible production diagnostics. No factual source-card changes were made; independent expert approval and capacity/latency targets remain outstanding.

Earlier 8 October craft implementation: safe Unicode notation in React/Swift, 42 shared fixtures, licensed accent-scoped pronunciation evidence/comparison, source provenance persistence and stronger first diagnostic guidance. That task's backend suite was 368 passed/27 warnings; web/Simulator/Catalyst builds passed. API label `base-craft-accepted-20261008`, fingerprint `aac8b451dd050276`; same resident base model/settings. [Its report](backend/evaluation/craft-quality-2026-10-08.md) retains the initial correction failure and wrong compound duration calculations. One focused five-case adjustment met hard limits, but four first-diagnostic replies remained semantically partial. Guided factual rhyme override/no-lyrics and complete set plans have separate proofs. No expert/release approval.

## Requested architecture sequence: A/B implemented; C foundation implemented; D later

**A — typed theory evidence and grounded explanations.** Supported chord/scale/membership/duration subrequests now compute bounded typed results through existing functions. Exact fractions, units, assumptions, supported scope and missing-input status are inspectable. The existing runner renders facts, supplies evidence to the model, validates scoped factual claims, attempts at most one correction and persists accepted messages/sources/profile/evidence atomically. Repeated contradictory explanation returns an honest validated facts-only fallback when hard limits permit. Unsupported inversions/extensions/scales remain explicit; no client duplicates calculations. Additive `0003_message_tool_evidence` preserved all 1,106 pre-existing messages.

**B — diagnostic completeness.** Compact task-specific examples strengthen observation → conditional interpretation → reversible test → fair perceived-loudness comparison for compression, mono, kick/bass and overload. Brevity/guided rules remain. Actual answers still omit some practical compensation/headroom/conditional details; all four initial diagnostic replies were partial or incomplete. A narrow gritty-level trigger recheck improved clipping guidance without establishing a full semantic pass.

Historical A/B full suite: **595 passed/41 warnings in 6.87 s**; web and Simulator/Catalyst builds passed. Fresh real-MLX captures distinguish deterministic facts from explanations and preserve initial validator false positives, a genuine fractional contradiction surviving one correction, and an incorrect creative Gm/C pivot suggestion. Web refresh and actual Simulator process reopening display the same three evidence records and correct 64-second combined answer. Shared decoding fixtures and real Swift transport are separate proofs. [Contract](backend/API_CONTRACT.md) and [current report](backend/evaluation/grounding-quality-2026-10-08.md) define the limits.

Historical A/B final API was `base-grounding-handoff-20261008` / `0ba6711c0eb64a15`, retaining the same model/settings. Its narrow tempo-vs-count parser fix still returns honest fallback for the genuine fractional contradiction: 17.044 s first text, 17.055 s completion and 8.686 s correction. A separate real non-streaming combined request accepted correct D-major membership/16-second facts without retry in 9.772 s. These small sequential measurements are not speedup or capacity claims.

**C — private-beta foundation implemented.** Identity/ownership, shared client authentication, conservative admission/body/audio bounds, exact isolated recovery and measured single-request serving behavior are implemented/checked on 9 October. Native outage/reconnect now has targeted 10 October AX evidence with failed screenshots; full accessibility/authenticated landscape, Catalyst Keychain runtime and approved physical-iPhone connectivity remain acceptance gates. Retention/export and multi-worker quotas need explicit operational design. See [NEXT_STAGES](backend/NEXT_STAGES.md).

**D — durable audio/voice jobs, later.** Current request-local audio now has bounded decoding and a cancellable isolated worker. Durable owned job records/queues/restart recovery remain later work, justified by measured cost or an actual supported capability after C's identity/resource policies.

The next small experiment compares a verified deterministic duration explanation against the current model explanation path under fixed evidence/prompts/rubrics/settings. Both controlled duration explanations corrected once then fell back; compare requested explanation coverage, contradiction/fallback rate, usefulness and waiting time. Review creative harmonic suggestions and production comparison controls separately. Evaluation fixtures remain separate from runtime knowledge/training; independent human review is pending.

## Native iOS integration

The user's selected native SwiftUI app is implemented in [ios](ios/README.md): chat, music roles, local API connection settings, readable progress, Stop, server history and expandable sources. Simulator and Mac Catalyst builds passed. Real Swift transport checks verified source readback and zero-message cancellation. Catalyst and the actual iPhone 18 Pro Simulator on iOS 27.0 verified chat, source expansion, restoration after relaunch and buffered progress/Stop. The iPhone readback retained only its two accepted messages after Stop; browser Stop saved zero messages. These visible UI checks used the earlier `base-quality-review-20261007` runtime and have separate readbacks/screenshots.

The actual `ChatStore` fixture verifies that Stop preserves newly entered composer text and restores the original request only when the composer is empty. Its proof is separate from UI screenshots and uses no model generation. Earlier 8 October frontend buffering/Stop/source checks are retained in `quality-browser-verification-2026-10-08.json`.

Fresh grounding verification uses the isolated `grounding-native-verified-20261008` preview session. Web and native show the same Bb minor/F# major tones and 64-second duration, with three successful backend evidence records. Web refresh and Simulator process reopening retain facts/explanation/metadata; the new actual native transport check reads the same stored values independently. See [web observations](backend/evaluation/grounding-web-ui-2026-10-08.json), [native observations](backend/evaluation/grounding-native-ui-2026-10-08.json) and [native readback](backend/evaluation/grounding-native-transport-2026-10-08.json). Fresh web Stop/refresh preserved exactly the two accepted messages and three evidence records, with cancelled prompt/prose absent. These proofs used `base-grounding-accepted-20261008` / `5af29d8d5e992483`; later validator-only changes have their own captures.

Under the historical 8 October runtime `0ba6711c0eb64a15`, the [actual native APIClient readback](backend/evaluation/grounding-native-transport-handoff-2026-10-08.json) still restores that original answer/evidence identically. A separate [actual web source refresh](backend/evaluation/grounding-web-sources-ui-2026-10-08.json) restores a combined answer generated under `94d9002c65a3d34e`, its accepted KB1 source and three calculations. Generation and restoration runtimes stay distinct.

The model runs on the Mac, not the iPhone. Physical-device signing/connectivity, native audio/Studio tools and App Store distribution remain future work. No Apple team/signing, model settings or deployment configuration was changed for this prototype.

## Stage 2: reviewed knowledge and examples

| Area | Content needed |
|---|---|
| Lyrics | Original coaching/critique, imagery, rhyme, stress, hook structure and conversational follow-ups |
| Beat making | Rhythm, drum/bass interaction, sound selection, synthesis and arrangement decisions |
| Production | Diagnostic compression/EQ/headroom/phase/mono workflows and level-matched comparisons |
| History | Attributable summaries, dates/context and publisher records |
| Current industry | Official articles, publication dates, retrieval times and supporting excerpts |
| Future audio | Permissioned recordings/stems, annotations, evaluation clips and rights/provenance records |

Keep retrieval documents, training examples and held-out evaluation distinct. Tag task families/source topics and record reviewer/rights status. A public webpage does not grant blanket permission to reuse audio or lyrics.

Added collection: 5 lyric and 9 production cards, 4 explicitly dated official announcements, alongside 14 existing history cards. Primary-source agent checks are recorded in `backend/knowledge/sources/`; independent human/music expert and rights approval remain pending. The separate 27-case workflow challenge includes a multi-turn case and three optional long-input variants (31 replies total). The 7 October response-quality challenge/follow-up/durable variants are also evaluation-only, with original failed attempts retained under their original labels.

The v5 corpus contains 14 fact cards and 342/133/132 train/validation/test rows: authored summaries/exercises plus inherited synthetic behavior/theory. It is not a professional audio corpus. Exact-prompt/concept separation does not remove template-family overlap.

Additional training follows reviewed examples and independent challenge criteria. Compare every candidate against the base under the same app prompt, retrieval and generation settings. Training loss alone does not select an adapter.

## Stage 3: small private beta

Proposed initial workflows: lyric coaching/original text hooks, beat/arrangement guidance, supported theory/set preparation and uploaded-audio estimates with uncertainty.

Before sharing a multi-user build, complete C's remaining acceptance: approved trusted HTTPS and physical-device signing/connectivity; actual auth/source/calculation/history/Stop/expiry/account-change UI; focused accessibility; retention/export/backup policy and measured latency targets. Explicitly map only reviewed legacy histories, bound full-history restoration when scaling and retain one API worker until shared atomic quotas/host capacity are proven. The current loopback preview has enforced invite-only identity/ownership; HTTPS templates are inactive. Exact gates are in [NEXT_STAGES](backend/NEXT_STAGES.md).

Have a few producers/lyric writers finish defined tasks. Record completion, factual failures, unnecessary questions, waiting time and useful feedback. Use those results to guide changes.

## Stage 4: voice and deeper Studio capabilities

Implement speech input/output, transcription, improved audio analysis, reference generation and Studio actions as separate capabilities. Each needs explicit inputs, actual tools, observable state and suitable evaluation. Preview reversible Studio changes and provide undo. D's later owned durable upload/job lifecycle needs idempotency, persisted states and restart recovery in addition to the current worker's decode/deadline/cancellation/cleanup bounds. Keep small theory calculations in the request path.

Singing, stem separation, MIDI import and real audio generation are currently unavailable. Describing them in text does not establish capability.

## Open decisions and immediate handoff

- First beta workflow and audience size.
- Website hosting/backend stack and model-serving location/capacity.
- Approved sources, reviewer availability and rights policy.
- Acceptable first-text/completion latency targets by workflow.

Next: finish full VoiceOver/large-text/authenticated-landscape workflows, compare verified duration explanations with the slow fallback-prone model path, and obtain approved trusted endpoint/signing/device prerequisites for actual physical-iPhone verification. Decide legacy ownership explicitly and define retention/export before invitations. Review retained fractional explanation/creative pivot and pronunciation/prosody/production failures independently under frozen conditions. D's durable jobs remain later work. No training, adapter promotion, commit or public deployment was performed.

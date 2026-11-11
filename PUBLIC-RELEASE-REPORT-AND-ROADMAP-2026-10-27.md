# DJ Copilot public-release report and roadmap

Prepared 27 October 2026. Target: signed-in public beta on 30 October 2026, subject to the release gates below. This report covers the locally developed website/Copilot integration; it is not production certification. DigitalOcean and production services have not been accessed or changed.

## Decision and scope

The user approved access for anyone signed in, with strict usage limits. The 50 output tokens/second and twice-baseline targets move after launch. Accuracy, privacy, representative response-time testing and dependable operation remain launch requirements. Keep the current pinned Gemma baseline and existing website login. Avoid new training, model promotion and unrelated features during the release window.

Current verdict: the local foundation works, but the signed-in public beta is not ready for approval today. The highest-priority blockers are a confirmed instruction-parser defect, incorrect musical explanations, incomplete final acceptance tests, public-use limits and an unselected always-on inference host.

## Present status

| Feature | Verified evidence | Current assessment |
| --- | --- | --- |
| Website login integration | Existing website login supplies Copilot identity; no second login. Normal SSO and immutable ownership mapping tested with disposable accounts. | Implemented locally. Final deployed-domain expiry/logout/revocation checks remain required. |
| Conversations and privacy | Owner restoration, foreign404/guest401, exactly-once accepted turns and zero saved messages for failed/cancelled cases verified. Citation metadata survived refresh. | Scoped local checks passed; not a full production security audit. |
| Streaming, correction and Stop | Actual browser accepted mid-generation instructions, removed stopped provisional output, restored the exact stopped request to the composer, and saved only one accepted revised turn. One title task corrected once and passed. | Implemented locally. Correction-stage cancellation and final-host failure recovery still need checking. |
| Title instructions | The latest browser request for three original two-word track titles was interpreted as exactly two words for the whole answer, with no title-count rule. Both six-word candidates were falsely rejected; zero messages/turns saved. | Confirmed application bug; not fixed in the current code snapshot. It must be repaired before model comparison or release. |
| Musical usefulness | Simple lyrics, contextual follow-up and supplied EQ read work in checked cases. A sidechain-filter explanation instead described external sidechain routing. Vocal masking advice included contradictory EQ suggestions. | Quality blocker. Improve focused evidence/retrieval/guidance and retest independently. Application acceptance does not establish factual correctness. |
| Eight-band EQ | Native DSP and desktop-browser checks cover frequency/gain/Q, response curve, smoothing, bypass, reset, stereo levels, seeking and source-switch reset. Actual control-read answer included700Hz,+2dB,Q3.2. | Good local evidence; actual-phone verification remains open. No processed export is provided by this player. |
| Voice | Local prerecorded speech transcribes into the composer without auto-send, preserving typed text. Backend handling is authenticated and bounded. | Real hardware recognition was wrong in the checked trial. Retry deferred by user; no new microphone capture. Fix and verify, or explicitly exclude voice from the initial public scope. |
| Website presentation | Safe answer tables work across three maintained frontends. Narrow desktop viewports320/390px, keyboard focus and reload restoration checked. Original font assets preserved. | Desktop checks passed; physical iPhone/Android checks remain incomplete. |
| Automated verification | Last full backend suite:1,989passed,1skipped,103warnings. Frontend evidence:1,127passed,69skipped; zero lint errors/27warnings, type checks and builds passed. Current78pinned app files match the backend-tested snapshot. | Strong regression evidence, not release approval. Newly discovered failures are not covered by those passing tests. Rerun checks after repairs. |
| Original accounts/data | Fresh26October read-only audit:all1,976original Copilot rows present;1,975exact matches plus the same specifically verified expiry-only synchronization. All18original credential/email fingerprints match; zero unexplained changes. | Scoped preservation passed. No full media rehash or production audit. Cleanup must remain exact and guarded. |
| Public access and abuse controls | Website has global Copilot enable/disable and beta-access policy. API has per-user rate limits, one in-flight request per user and one global generation slot. Admission is process-local and has no waiting queue. | Public policy and quotas need explicit configuration/testing. Do not add workers and assume these limits remain global. Daily/global budgets and cross-process enforcement need verification or implementation. |
| Hosting | Local preview/API/model run on the Mac. Production baseline supplied by user is1vCPU,2GB RAM,70GB disk. | Always-on inference host and staging domain are not selected. The current Apple-Silicon MLX serving stack needs compatible inference hosting; the small website server is not validated for it. No public chat capacity is established. |

## Response-time evidence

The useful-answer target remains25seconds in the representative acceptance workload. Earlier observations above25seconds remain on record; no universal maximum is claimed.

- Recent post-reboot examples:5.62seconds for an accepted steered lyric reply;11.30seconds for an accepted title reply with one correction.
- Latest warm workload attempted7of10frozen cases:6application-accepted,1application-parser failure,3unrun after the failure. Five accepted cases used model generation; one was a deterministic calculation. Model first-text traces were1.72–3.42seconds, but first nonempty text can be an incomplete word or acknowledgment and is not automatically the first useful answer.
- Sampled substantive text was visible within approximately2.6–5.6seconds in the accepted model cases reviewed. This is a conservative observation bound, not native throughput. Final completion took roughly2.84–14.81seconds in those examples; one final-paint metric was not captured and its done-event timing remains separately labeled.
- A separate uncontrolled-idle probe showed text at17.73seconds and completion29.04seconds, but its sidechain explanation was incorrect. It does not pass useful-answer quality acceptance.
- The full cold-model/API/reload/idle matrix and ten valid warm references have not passed. The warm cohort's parser failure stays in the results; it must not be erased by rerunning the same question for a cache hit.

## Three-day release roadmap

### Day1:27–28October — remove known blockers and freeze scope

1. Repair hyphenated per-title count scoping, including ordinary modifiers, exact/maximum bounds and quoted/reference material. Add regression tests using different operands and both chat endpoints. Preserve the observed failure.
2. Repair detector-filter versus external-key explanations and vocal-masking guidance using primary-source verification and bounded task-specific evidence. Preserve human/domain-review-pending provenance. Do not replace creative/model output with hardcoded answers.
3. Configure public access for authenticated website users while retaining account ownership, CSRF, logout/revocation and final-save checks. Preserve all current accounts, passwords, conversations and media.
4. Add or verify durable per-user daily and global budgets. Proposed starting policy to validate:one active request/user,two new chat submissions/minute/user,twenty/day/user,and one global generation slot until capacity testing supports more. Separate cheap history/account reads from generation limits. Show honest busy/retry messages and retain unsent work. These are proposed values, not proven capacity or applied settings.
5. Select the always-on inference host and private staging domain. Confirm budget, private transport, TLS and source/provider usage rights. No purchase, new private-data destination or deployment is authorized by this report.

Exit evidence:the two confirmed regressions fixed, source-backed answer checks pass, public policy/quotas tested, and a concrete host/staging path approved. No new model or training experiment is required for this milestone.

### Day2:28–29October — verify the complete release candidate

1. Run the full backend suite, frontend tests/type checks/lint/builds after the final repair. Investigate skipped tests and warnings relevant to release; do not count them as passes.
2. Complete representative factual, creative, contextual, production, title and tool cases. Review musical correctness, scope and source support separately from formatting acceptance.
3. Run first-use scenarios with at least five independent trials per applicable model/API/reload/idle scenario and ten warm references. Keep all failures and report sample count, median, empirical p95 and worst case. Measure first useful visible text and completion separately.
4. Test expiry/logout while streaming, cross-user denial, Stop before/while correction, retry after outage, exactly-once persistence, history/citation refresh and network interruption. Use disposable accounts and synthetic audio only.
5. Test iPhone Air Safari and Mi Pad6Chrome once connected, including keyboard, menus, uploads, playback/seek, Stop and microphone. Label the Mi Pad as an Android tablet; it does not prove Android-phone layout compatibility.
6. Run a small isolated staging capacity test with bounded arrivals. Observe busy responses, latency, memory, errors and recovery. Do not run a40–50k-user test or test the public website.

Exit evidence:no critical privacy/data-loss/security failure,no known false constraint rejection, representative useful answers meet the agreed response-time gate, and critical mobile flows work on the actual tested devices. Voice must either pass or be explicitly removed from the launch scope.

### Day3:29–30October — stage, rehearse and decide

1. Produce a clean versioned release folder with dependency/configuration manifests and no secrets or local test data. Keep user uploads and databases outside code replacement paths.
2. Prepare verified database/storage backups and a restore rehearsal in an isolated environment. Review additive migrations and rollback compatibility; never reset or reseed production accounts/media.
3. Verify staging TLS, website-to-Copilot authentication, proxy streaming/timeouts, quotas, health/readiness, monitoring and an independent Copilot kill switch. Keep model/control endpoints private.
4. Rehearse rollback and service recovery. Check that disabling Copilot preserves the website, accounts, uploads and unsent drafts.
5. Remove only exactly identified disposable fixtures after preserving test evidence. Run final smoke tests and obtain explicit deployment authorization.
6. If every gate passes, begin a limited-capacity signed-in public beta. Availability to all signed-in users does not imply unlimited simultaneous generations. Publish clear limits and use feedback/error/latency reports to expand gradually.

If hosting or critical quality/privacy tests are unresolved on30October, keep the existing website running and postpone the Copilot public opening. A deadline must not turn an unverified result into a pass.

## Evidence links

- [Backend full suite](backend/evaluation/stage10-backend-full-2026-10-25.json)
- [Frontend final checks](backend/evaluation/table-frontend-final-checks-2026-10-25.json)
- [Post-reboot browser checks](backend/evaluation/post-reboot-browser-checks-2026-10-26.md)
- [Successful one-correction title trial](backend/evaluation/title-correction-browser-2026-10-26.json)
- [Original-data preservation](backend/evaluation/original-data-preservation-verified-2026-10-26.md)
- [Citation restoration](backend/evaluation/citation-stored-restoration-2026-10-26.md)
- [Fresh quality protocol — prepared, not executed](backend/evaluation/fresh-quality-protocol-2026-10-27.md)
- [Smaller-model lineage evidence — no promotion](backend/evaluation/qwen35-lineage-samples-2026-10-27.md)

The latest failed warm title case and full synthetic replies remain in private evaluation receipts, separate from runtime knowledge and training data. This report publishes no account IDs, credentials, private conversations or microphone recordings.

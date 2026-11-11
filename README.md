# RORO DJ Bot — full development repository

Website, DJ Copilot / Lyric Lab, web clients, iOS app, dashboard, tests and operator tooling. Start with [repository contents](REPOSITORY-CONTENTS.md), the [website guide](<main website/README.md>) and the [current beta preparation report](SIGNED-IN-BETA-PREPARATION-2026-11-11.md). Private account data, credentials and model weights are intentionally kept outside Git. This push does not deploy the website.

---

# roroDJ / Lyric Lab

roroDJ is a local music copilot for DJs, beat makers, lyric writers, singers and musicians. The intended website destination is **Lyric Lab on roromusic.de**. Local website authentication integration is implemented; public deployment remains planned work.

## Current state — 14 October 2026

Local website SSO and earlier privacy/payment/media repairs are preserved. Added atomic verification/code-attempt/deactivation guards, payout concurrency locks, owner-bound resumable uploads with off-thread hashes, settlement-aware cleanup, scoped catalogue fixes, bounded database pools and safer Docker packaging. The model/settings remain unchanged. Browser verification covered resume/Cancel, private media bytes/playback/seek, Stop, restored accepted answers/evidence and website logout.

**1,091 backend tests pass** (54 warnings/one optional context test separately exercised). **810 website tests and all 54 separately run PostgreSQL cases pass**; types/builds pass and lint retains zero errors/25 warnings. Source boundaries are in the [14 October report](backend/evaluation/website-local-repairs-2026-10-14.md). Original 18,483 website rows, 15 password hashes, 1,901 SQLite rows, 172 stored files and 316 public assets are preserved; current disposable accounts/data removed. No DigitalOcean contact, public tests/deployment, real providers, purchases, training or commits.

[Website preview](http://localhost:3000/lyrics) · [Standalone preview](http://localhost:5173/) · [Runtime fingerprints](backend/evaluation/continuation-final-provenance-2026-10-14.json). Model 7190 was restored with the same pinned revision/configuration when old processes were absent, then retained. Earlier PID8183 claims below are dated history.

The user-confirmed live hardware baseline is **1 vCPU / 2 GB RAM / 70 GB total disk**; topology/free disk/usage are unverified. Two bounded local resource attempts failed queue-drain acceptance; neither proves capacity. Physical devices, production TLS/storage/providers, operational reconciliation, query/worker budgets, shared AI admission and musical review remain release gates. [Two infrastructure plans and rollback checklist](deployment/private-beta/small-server-validation-2026-10-13.md).

## Earlier handoff — 13 October 2026

Local website/Copilot recovery repairs are implemented and verified: website SSO remains the identity authority; credential races, notification revocation, durable PostgreSQL jobs, resumable payment effects, bounded streaming uploads, worker leases/audio versions, global catalogue prices and mobile player defects are repaired. Safe phone M4A analysis and website decoder restrictions are tested. Fonts, design, beat finder, original accounts/conversations/media and uncommitted work are preserved.

**1,047 backend tests / 736 website tests pass**, with six real PostgreSQL tests separately passed, type checks and all web builds passed; lint has zero errors/25 warnings. Two new disposable accounts and their data were removed. All 17,921 original website rows, 15 password hashes, 1,901 SQLite rows and 172 original stored/mail files are preserved, with one explicitly reported session logout. Unattributable anonymous telemetry was conservatively retained.

[Local website](http://localhost:3000/lyrics), [standalone preview](http://localhost:5173/), [repair report](backend/evaluation/website-implementation-handoff-2026-10-13.md) and [runtime provenance](backend/evaluation/implementation-handoff-provenance-2026-10-13.json). Model process 8183, pinned base revision/settings and standalone process 8185 remain unchanged. No DigitalOcean contact, public deployment/stress, real purchases, commits or training.

Remaining gates: resumable uploads are designed rather than implemented; uncertain orphan outcomes require manual reconciliation; physical iPhone/Android, production TLS/storage/providers, database/inference budgets and staging capacity remain unverified. One title response took 40.98 seconds, mostly waiting for first provider content. Stable desktop video/poster samples did not establish video as the stutter cause. No 40–50k concurrency claim is made.

## Earlier runtime recovery — 10 October 2026

On 10 October, the prior API/model/frontend processes were absent. The loopback preview was restored under `private-beta-resumed-20261010` with current model/API/frontend PIDs **8183/9016/8185**, the same pinned model/settings and API source fingerprint `0c515d6993731fde`. Fresh health, readiness, model inventory and web checks returned 200; capacity was active 0/available 1/queue 0. [Resumed runtime evidence](backend/evaluation/private-beta-resumed-runtime-2026-10-10.json) records this recovery. Tests, builds, latency and the full native UI acceptance set below remain dated **9 October**. Only the API was restarted for the targeted native outage/reconnect check (initial PID 8184 → current 9016); model 8183 and frontend 8185 stayed running.

On 10 October, recovered Device Hub controls verified native sign-in/owned history, the idle-API outage error “Could not connect to the server.” and recovery after tapping “Connect and check sign-in”: the same 10-second answer and expanded verified calculation returned. This is actual accessibility-control observation; screenshot capture remained blank, so no new visual, VoiceOver or physical-device acceptance is claimed. [native reconnect accessibility evidence](backend/evaluation/private-beta-native-reconnect-ax-2026-10-10.txt).

- The private-beta foundation now uses invite-only accounts, Argon2id password hashing and revocable 12-hour opaque sessions. Web uses an HttpOnly SameSite cookie plus CSRF verification; SwiftUI uses an endpoint/user-scoped Keychain bearer credential. Both resolve to the same backend user and owned conversation list. No public registration or default account is provided.
- Every private chat/session/audio path authenticates. Repository reads, saves, version checks, deletion and accepted-turn replay enforce ownership; expiry/revocation is rechecked at acceptance. Migration `0005_private_beta_identity` preserved every original column of **542 conversations, 1,228 messages and 35 accepted turns**. All 542 legacy conversations remain unowned and inaccessible until an administrator explicitly maps reviewed IDs/versions.
- Single-process admission permits one active chat/audio request globally and per user, with no queue; rate defaults are 20 private requests/minute and 6 login attempts/IP/minute, with two concurrent password hashes. Bodies, uploads, audio decoding and execution deadlines are bounded. The API remains on loopback; trusted HTTPS examples are prepared but inactive. See [security and recovery](SECURITY.md), [API contract](backend/API_CONTRACT.md) and [private-beta report](backend/evaluation/private-beta-foundation-2026-10-09.md).
- Last verified preview: **Gemma-4-E4B base through MLX, without an adapter**. This is a local preview choice after a targeted comparison, not release approval.
- `v5-history` finished 400 iterations, assistant-only validation loss **0.295**. Its loss is not comparable with older unmasked v1–v4 losses. App answers showed production and lyric failures; the adapter remains experimental.
- Original v5 benchmark: **200 requests, 190 completed, 10 provider errors**. All ten completed on retry. Original failures remain recorded; their cause is unconfirmed.
- Same-runtime workflow comparison: **31 completed replies each for base and v5, zero provider errors**. Agent rubric review favored base (15 fully met cases versus 12 for v5); this is a small sampled comparison, not independent expert approval. Subsequent base corrections have separate captures.
- Added scoped measurable response rules and a shared acceptance runner: one correction maximum, selective buffering, typed constraint failures and atomic accepted-turn persistence. Durable guided slots skip supplied facts beyond the recent history window.
- Added a [native SwiftUI iOS client](ios/README.md) with chat, progress, Stop, role selection, saved history and expandable sources. Earlier anonymous UI was verified on Simulator/Catalyst; current authenticated results have separate dated evidence, and Catalyst Keychain runtime remains unverified.
- Safe Unicode notation in React/Swift preserves raw messages; 42 shared cases cover math/IPA, code, currency and literals. Bounded licensed pronunciation evidence supports explicit pair judgments, recorded variants, sources and honest unknowns; production first-answer precision remains partial in live checks.
- Citation metadata is saved with messages; guided policy persists beyond the recent-message window; complete set plans and unsupported listening requests use bounded application tools.
- Combined theory requests now compute supported chord/scale/membership/duration facts before generation. The existing runner supplies typed evidence, validates the model explanation, allows one correction and saves accepted facts, sources and messages atomically. Web and SwiftUI expose the same backend-rendered calculation disclosure.
- Task-specific diagnostic guidance now links observation, conditional interpretation, a reversible experiment and a fair loudness comparison. Live replies still omit some practical controls; this is a measured improvement with remaining semantic weaknesses.
- 9 October private-beta backend suite: **882 passed, 48 warnings in 21.31 s**, including the UTC-date regression. Final web auth/URL-restoration/evidence/42-notation/build checks and standard ad-hoc signed Simulator/Catalyst builds pass. Actual Swift APIClient authentication/ownership/replay and signed Simulator Keychain login/relaunch, owned sources/calculation, no-save Stop, second-account isolation and controlled expiry clearing pass. Larger Dynamic Type/keyboard and VoiceOver activation/focus were observed; full accessibility workflow acceptance remains pending. The original unsigned Keychain failure is retained. The large 3D chunk warning remains.
- Live retrieval now uses a replaceable provider, safe bounded underlying-page fetching, separate publication/modification/event/check dates, public-query caching/deduplication and scoped citation/version/date/beta checks. Default DDGS/duckduckgo has real successes and empty repeats; optional Brave is fixture-tested and requires server credentials plus verified storage/AI-use rights. [Provider setup/provenance](backend/SEARCH_PROVIDERS.md).
- Web/native dispatches include an optional UUID accepted-turn key. Identical retries restore the accepted response without another generation or saved turn; changed-payload key reuse conflicts. Migration 0004 preserves legacy histories.
- Controlled frozen-runtime capture completed nine transactions: five quality-accepted, two ordinary unchecked and two calculation-explanation fallbacks. Direct calculation completed in **0.159 s**; the two requested explanations took **93.520/70.031 s**, each spending one correction before saving verified facts only. Model generation dominates the measured cost; cache reuse reduces first-provider-content waits but decoding varies. [Measured stages and limitations](backend/evaluation/private-beta-latency-analysis-2026-10-09.md).
- Live capacity checks verified one active request/zero queue, same-user overlap 429, other-user overlap 503, cancellation with zero saved messages and successful recovery/replay. Consistent isolated restore matched all tables at its capture (557 conversations/1,252 messages/47 accepted turns); every original 542/1,228/35 record remains unchanged and unowned.
- Authenticated web and signed Simulator checks verify owned source/calculation restoration, no-save Stop and account isolation. Web refresh retains the native-created 10-second answer/card; native Keychain relaunch retains sign-in, and controlled expiry clears it. Native source navigation reached its exact HTTPS address; Safari onboarding prevented a page-content claim. Outage/reconnect was pending on 9 October; the targeted 10 October AX-observed recovery above supplies narrow new evidence. Full accessibility and Catalyst Keychain runtime remain unverified. A physical iPhone still needs an approved reachable trusted HTTPS endpoint, signing team/profile and connected device; none is configured. [Detailed UI proof and limitations](backend/evaluation/private-beta-foundation-2026-10-09.md).

Read the [private-beta implementation/evaluation report](backend/evaluation/private-beta-foundation-2026-10-09.md), [earlier web/native UI report](backend/evaluation/live-ios-ui-2026-10-09.md), [live retrieval implementation report](backend/evaluation/live-ios-quality-2026-10-08.md), [earlier grounding verification](backend/evaluation/grounding-quality-2026-10-08.md), [shared evidence contract](backend/API_CONTRACT.md), [next-stage requirements](backend/NEXT_STAGES.md), [earlier craft verification](backend/evaluation/craft-quality-2026-10-08.md), [roadmap](ROADMAP.md), [context](CONTEXT.md) and [daily log](DAILY_LOG.md). Historical reports and original failed replies remain intact.

## Capabilities and boundaries

| Area | Available | Limitation |
|---|---|---|
| Chat | Five roles, streamed answers, saved conversation/profile/citations/tool evidence, persisted guided policy | Free-form model answers still need semantic review |
| Lyrics | Original text hooks, critique, rhyme/prosody guidance | No singing or rendered vocal audio; text quality needs review |
| Theory | Supported chord/scale/membership facts and exact bar durations with explicit meter/tempo units, including combined explanations | Unsupported chords/scales/units stay qualified; broader harmony and creative suggestions need review |
| Set planning | Complete four-phase plans with times, tempo bounds and transitions; short input follow-ups | Broad arrangement advice still uses the model |
| Knowledge | 32 sourced cards: 5 lyrics, 9 production, 14 history, 4 dated announcements; only used citations shown | Agent checked; independent music expert/rights review pending; legacy notes remain unsourced |
| Current information | DDGS/duckduckgo discovery, reviewed safe publisher/reporting pages, evidence/date/citation validation and honest fallback | Intermittent discovery; snippets and historical announcements do not establish latest/comprehensive facts; Brave live access unverified |
| Audio | Upload estimates for duration, BPM, strongest pitch class, peak/RMS, clipping, silence, brightness | Confidence is heuristic; pitch class is not confirmed musical key; no direct model listening |
| Studio | Browser playback, 8-band EQ, visualizer; exact supplied-state reporting | Chatbot does not directly control playback/EQ or inspect DAW routing |

Transcription, stem separation, MIDI import, real audio/beat generation and interactive musical voice sessions are future features.

## Next work

1. Compare a verified deterministic duration explanation with the current model-explanation path, keeping the same evidence/model/settings. Both controlled explanation samples used one correction and still fell back; measure explanation coverage, correctness and waiting cost. Review the retained pivot-chord, diagnostic loudness, rhyme/prosody and source-scope weaknesses independently.
2. Complete full VoiceOver/large-text workflows and authenticated landscape checks, then obtain approved trusted physical-iPhone connectivity/signing. Catalyst Keychain runtime remains unverified. Agree on workflow latency targets and retention/export policies; the measured one-request envelope is not a multi-worker capacity claim.
3. Add durable audio/voice jobs later when measured work or an actual new capability requires them. Current audio uses a bounded cancellable worker inside the request, with no durable job queue.
4. Keep v5 experimental and require an unchanged-runtime comparison before promoting any adapter. No new training was started.

## Architecture

```text
React / Vite / TypeScript + SwiftUI
  ├─ sign-in / owned history / streamed chat and evidence restore
  └─ local Web Audio playback / EQ / visualizer (web only)
                    │
             FastAPI orchestration
  ├─ validated identity / ownership / CSRF / bounded admission
  ├─ typed deterministic theory evidence / supplied Studio state
  ├─ evidence-grounded explanations / shared validation and one correction
  ├─ structured set-plan context
  ├─ keyword retrieval (semantic mode optional) / web search
  ├─ SQLAlchemy sessions (SQLite default)
  ├─ bounded uploads / cancellable isolated audio worker
  └─ MLX, Ollama or fallback text provider
```

Heavy speech/audio features belong behind separate adapters/workers. Existing Gemma models are fine-tuned with LoRA; this project does not train a foundation model from scratch.

## Local setup

See [REQUIREMENTS.md](REQUIREMENTS.md) for exact MLX commands, dependencies and migrations. Use separate terminals for model server, API and frontend.

```bash
cd backend
python3.12 -m venv .venv
.venv/bin/python -m pip install -e ".[dev,audio]"
RORODJ_AUTH_COOKIE_SECURE=false \
.venv/bin/python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

The default provider is fallback unless overridden by environment or an existing `.env`. A configured but unavailable model provider returns an error; it does not silently switch to the fallback.

In another terminal:

```bash
cd frontend
npm install
npm run dev
```

Open [frontend](http://127.0.0.1:5173/) and [API docs](http://127.0.0.1:8000/docs).

Provision a unique local account after migrations have run. The CLI prompts without echoing the password; it never accepts a plaintext password as a command argument:

```bash
cd backend
.venv/bin/python scripts/private_beta_admin.py create-user your-account-name
```

Use that same account in web and SwiftUI. A preview URL/session ID is only a restoration hint and cannot authorize a conversation. See [SECURITY.md](SECURITY.md) for recovery, explicit legacy mapping and protected backups. Never use the development HTTP exception for a remote device.

For the current base preview, first start the MLX server using REQUIREMENTS.md, then launch the API:

```bash
cd backend
RORODJ_MODEL_PROVIDER=mlx \
RORODJ_MODEL_NAME=gemma4-base \
RORODJ_MLX_URL=http://127.0.0.1:8080 \
RORODJ_RUN_LABEL=private-beta-resumed-20261010 \
RORODJ_AUTH_COOKIE_SECURE=false \
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1
```

MLX requests use `default_model`: the model actually loaded by its server. `RORODJ_MODEL_NAME` is a reporting label on this path; it does not select a different model or adapter.

Ollama alternative: `ollama pull qwen3:8b`, then launch the API with `RORODJ_MODEL_PROVIDER=ollama RORODJ_MODEL_NAME=qwen3:8b`.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `RORODJ_ENV` | `development` | Environment label |
| `RORODJ_MODEL_PROVIDER` | `fallback` | `fallback`, `ollama`, `mlx` |
| `RORODJ_MODEL_NAME` | `qwen3:8b` | Ollama model; MLX reporting label |
| `RORODJ_RUN_LABEL` | `unlabeled` | Runtime/evaluation identity |
| `RORODJ_SEARCH_PROVIDER` | `ddgs` | Named DuckDuckGo discovery; optional `brave` |
| `RORODJ_BRAVE_SEARCH_KEY` | unset | Server-only Brave credential; never embed in a client |
| `RORODJ_BRAVE_SEARCH_RIGHTS_CONFIRMED` | `false` | Operator confirmation of applicable storage/AI-use rights; does not itself grant rights |
| `RORODJ_OLLAMA_URL` | `http://localhost:11434` | Ollama endpoint |
| `RORODJ_MLX_URL` | `http://localhost:8080` | MLX endpoint |
| `RORODJ_WARM_MODEL_ON_START` | `true` | Background Ollama warmup |
| `RORODJ_RETRIEVAL_MODE` | `keyword` | Export `semantic` for optional embeddings |
| `RORODJ_EMBED_MODEL` | `nomic-embed-text` | Optional embedding model |
| `RORODJ_CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Browser origins |
| `RORODJ_AUTH_COOKIE_SECURE` | `true` | Secure cookies; explicit `false` accepted only for development loopback HTTP |
| `RORODJ_AUTH_SESSION_HOURS` | `12` | Absolute credential expiry; no automatic refresh |
| `RORODJ_USER_REQUESTS_PER_MINUTE` | `20` | Sliding-window private API rate per validated account |
| `RORODJ_USER_MAX_INFLIGHT` / `RORODJ_GLOBAL_MAX_INFLIGHT` | `1` / `1` | Process-local chat/audio admission, queue depth zero |
| `RORODJ_LOGIN_ATTEMPTS_PER_MINUTE` / `RORODJ_LOGIN_MAX_INFLIGHT` | `6` / `2` | Per-peer-IP login attempts / active hash operations |
| `RORODJ_EXPENSIVE_REQUEST_TIMEOUT_SECONDS` | `120` | Preparation through correction/persistence deadline |
| `RORODJ_JSON_BODY_LIMIT_BYTES` / `RORODJ_BODY_READ_TIMEOUT_SECONDS` | `65536` / `15` | Bounded pre-parse body/read deadline |
| `RORODJ_MAX_UPLOAD_MB` | `10` | Audio file limit in MiB, plus separately bounded multipart overhead |
| `RORODJ_AUDIO_MAX_DURATION_SECONDS` / `RORODJ_AUDIO_TIMEOUT_SECONDS` | `60` / `45` | Decode/analysis duration and worker deadline |
| `RORODJ_DATABASE_URL` | `sqlite:///./data/rorodj.db` | Storage relative to backend cwd |
| `RORODJ_AUTO_MIGRATE` | `false` | Legacy compatibility flag; startup always applies Alembic migrations |
| `RORODJ_LOG_LEVEL` | `INFO` | Logging |
| `RORODJ_EVALUATION_CAPTURE_DIR` | unset | Optional bounded private candidate traces for synthetic `grounding-eval-*` sessions in evaluation mode |
| `WEB_SEARCH` | `on` | Export `off` to disable web lookup |

Settings in `config.py` support `backend/.env`. Retrieval/web switches are read directly from environment variables: export them in the launching shell. Keyword retrieval needs no embedding model. Semantic mode requires `nomic-embed-text` and additional memory.

## API and persistence

- `GET /health`: provider, model label, run label, application fingerprint.
- `GET /ready`: provider reachability/model inventory and available admission capacity.
- `GET /api/v1/capabilities`
- `POST /api/v1/auth/login`, `GET /api/v1/auth/me`, `POST /api/v1/auth/logout`
- `POST /api/v1/chat`
- `POST /api/v1/chat/stream`: NDJSON `status`, `delta`, `done`, `error`. `done` confirms persistence and includes sources, tool evidence and performance. Partial/cancelled turns are not saved.
- `GET /api/v1/sessions/{session_id}`
- `GET /api/v1/sessions?limit=20&offset=0`: owned summaries only.
- `DELETE /api/v1/sessions/{session_id}`
- `POST /api/v1/audio/analyze`

Private routes require a validated cookie/bearer session. Missing/expired/revoked credentials return `401`; private missing, foreign and unowned GET/DELETE targets return the same `404`. Ownership and admission preflight run before streaming headers. Limits return `429`/`503` with `Retry-After`; deadlines return `504` or typed `request_timeout` events. Existing constraint `422`, provider `502`, storage `503` and conflict `409` remain distinct. Conversation text, source metadata and typed evidence restore together. Accepted replies are saved atomically; cancelled/rejected provisional UI is removed. A commit already completed at the cancellation boundary can be restored/replayed using its original turn key. See [contract](backend/API_CONTRACT.md).

## Response acceptance and counting

One existing `ResponseContract` interprets the active request after masking quotation, code and reference boundaries. Explicit counts support titles, creative lyric lines, items, bullets/steps, words per title and whole-answer word ceilings; exact counts differ from maxima. Output-only, excluded-token, question-only and identifiable unchanged-edit checks are supported. Conflicting or uncertain rules are advisory. Viewpoint, image preservation and musical usefulness remain review concerns; pronoun evidence is advisory.

Words use NFC normalization, stripped Markdown/list prefixes and surrounding quotes. Contractions and internally hyphenated expressions count as one; phrase dashes separate words. Blank lines and recognized citation markers are ignored. Introductions and conclusions count toward whole-answer limits. Exclusions compare case-insensitive complete tokens; substring exclusion requires explicit wording. Creative text is never automatically replaced or truncated.

Both endpoints use one runner. Hard-constrained, lyric-sensitive and theory-evidence candidates wait for provider completion and validation, with at most one corrective generation. Rejected text exists only in the temporary correction context or explicitly enabled private synthetic evaluation traces. Repeated hard-format failure or incomplete output saves no turn. Repeated theory contradiction can save a validated facts-only fallback with an explicit explanation limitation. Ordinary answers retain incremental streaming; clients remove failed/stopped provisional assistant text. Application-tool answers are validated without model repair. Progress stages are `preparing`, `generating`, `validating`, `correcting`, `saving`.

Optional `quality` metadata describes acceptance/fallback status, rule IDs, advisory IDs, retry count and buffering; numeric performance fields separate theory calculation, preparation, initial generation, validation, correction and persistence. Source selection uses only the accepted answer's markers, including grouped citations. Guided state still needs no migration; additive migration `0003_message_tool_evidence` stores calculation metadata.

## Theory evidence and diagnostic limits

Supported theory uses existing application functions with bounded typed results. Duration calculations use exact fractions and retain explicit meter and tempo beat units; compound meter needs a tempo-unit clarification. Whole-chord membership checks every tone against major or natural minor rather than using root membership as proof. Unsupported extensions, inversions and scale forms stay unsupported. Quoted/reference values do not become inputs unless they are genuine governed operands.

The backend renders the facts and checks scoped chord-tone, membership, beat and duration claims in the explanation. It does not certify all musical prose or creative harmony. Live evaluation retained a genuinely wrong fractional-duration explanation after one correction and an incorrect Gm/C pivot suggestion; the former returned reliable facts with an honest limitation. Initial diagnostic answers were partial or incomplete, and the final clipping recheck still lacked a practical compensation control. Independent musical review remains pending.

## Notation and pronunciation evidence

Assistant/source notation uses a bounded plain-text grammar: explicit accidentals, numeric inline/block math, multiplication/division/comparisons, IPA/text wrappers and linear fractions. No HTML insertion or arithmetic evaluation. Stored and user text stay intact; code, URLs, currency, escaped literals and filenames are protected. Unsupported commands/powers and incomplete syntax stay raw. Run `npm run test:notation` from frontend; React and Swift share `verification/notation.json`.

Optional `pronunciation` response metadata and source `license`, `license_url`, `provenance` fields expose the selected scope, variants and comparison. Sources persist through existing message JSON. CMUdict 1.1.3 provides North American ARPAbet with a stated General American assumption; a five-entry RP reference is adapted/attributed under CC BY-SA 4.0. Broad/unsupported accents and missing words remain honest unknowns. See [source/licence notes](backend/app/pronunciation_data/README.md). Complex stress/performance and creative usefulness still need review; this is not exhaustive accent coverage or a pronunciation generator.

## Evaluation and training

[Evaluation instructions](backend/evaluation/README.md) distinguish captured evidence, checks and manual review. Use a new run label for changed code/model/prompt; existing benchmark labels resume only when runtime identity matches.

```bash
cd backend
.venv/bin/python scripts/benchmark_live.py --label new-base-run
```

This captures 200 real sequential requests and creates local evaluation sessions. It does not test concurrent capacity or establish professional music accuracy. Optional backend checks: `.venv/bin/python -m pytest -q`; frontend build: `npm run build` from frontend.

`training/data_history_v5/` has 342 train / 133 validation / 132 test rows. The pilot uses authored summaries/exercises and held-out historical topics; inherited synthetic task families still overlap. See [provenance](backend/training/run_provenance/README.md). Further training follows reviewed examples and independent challenge criteria. Historical datasets, adapters and raw captures retain their original results; loss/keyword flags are not approval scores.

## Docker and project map

`docker compose up --build` maps frontend/API ports, mounts `rorodj_data`, enables Alembic startup migrations and reaches host model services through `host.docker.internal`. MLX stays on the Apple Silicon host. Compose is a development setup; roromusic.de deployment remains to be designed.

- `backend/app/`: routes, schemas, storage, tools, providers, knowledge/source registry.
- `backend/migrations/`: Alembic schema revisions.
- `backend/tests/`, `scripts/`, `evaluation/`: regression tests, API runners, captures/reviews.
- `backend/training/`: builders, sources, datasets, logs, adapters, provenance.
- `frontend/src/`: chat and browser Studio.
- `ios/`: native SwiftUI app, Xcode project and transport/state verification fixtures.
- `dashboard/`: training charts and historical scorecards.

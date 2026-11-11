# roroDJ setup and requirements

## Current response-time acceptance target — 20 October 2026

The user-set maximum target is **20 seconds from Send/Enter to meaningful, validated browser-visible answer text**, including existing steering requests. Measure latest instruction to accepted display separately. Whole accepted paint is a conservative upper bound; arbitrary first characters, spinners, acknowledgements, provisional content and error replies are not success. Preserve model/settings, context, validation, privacy and exactly-once persistence; do not truncate requested work to pass timing.

**Not achieved after human ready:**5/26declaredbrowsercases submitted; titlesfirst47.452s and numberedsteps26.781s definitelymiss. Wholeacceptedmedian26.901s/p95-max99.414s isnotafirst-usefuldistribution. Twoordinarypartial-textcases remaininconclusive;21unexecuted after severehostcontention/paging. All5content/isolationchecks passed;0appfailures/refusals/corrections. Exactcleanup preserves18originalaccountfingerprints and1953fresh-baselineSQLite rows. Noappsource/model/settingschanges thistrial. [Latest report](backend/evaluation/copilot-ready-browser-report-2026-10-20.md), [receipt](backend/evaluation/first-useful-ready-browser-2026-10-20.json).

Latertransportanalysislocalizescafeplanadded7.47–7.48sbeforebrowserdoneprocessing;finalhandler→visibility423.4ms. Newidlewindow14.179%CPUpassed;isolated2stream/60eventprobeand200mslongtaskcontrolverifycollectiononly,0newmodel/SLOsamples. No latencyfix/quietfullrunclaim. [Experiment options](backend/evaluation/copilot-isolated-inference-experiment-2026-10-20.md).

Human readiness has been received; do not repeat the superseded wait-for-ready loop. Quiet-host acceptance still requires materially isolated conditions, then the fixed26cases and separate correction/Stop/steering checks. Existing owned audio reads0.241–2.919s andallpriorfailures retain their dates/scope; no general20s, capacity or release claim.

## Current website UI requirements — 17 October 2026

Use dark mode only. Do not expose light/system theme controls. Studio has one automatic animated view with automatic reduced-motion/graphics fallback and visibility suspension; do not add an animated/simple view switch. Preserve the website design, fonts, navigation, authentication and audio controls. The navigation tooltip must construct any cloned trigger within its client boundary. Current browser/test/build evidence and unresolved release gates are in [the pre-live report](PRE-LIVE-REPORT-2026-10-17.md).

Updated 10 October 2026 for the invite-only private-beta foundation and local runtime recovery. Commands assume separate terminals started from the project root. Tested machine: Apple M4, 16 GB unified memory. New checks are distinguished from the retained 8 October evidence in the [private-beta report](backend/evaluation/private-beta-foundation-2026-10-09.md). Argon2 authentication was added; the inspected model and generation settings remain unchanged.

## System and packages

- Python 3.11+, with **3.12** used in recorded runs.
- Node 18+ and npm, as documented for this frontend.
- Apple Silicon/Metal for MLX. API/frontend can also use Ollama or fallback.
- Optional Homebrew, Ollama and Docker Desktop.
- Separate `.venv-train` for MLX; the API dependencies do not install it.

`backend/pyproject.toml` is authoritative: FastAPI, uvicorn, pydantic-settings, python-multipart, httpx, NumPy, DDGS, SQLAlchemy, Alembic and pinned `argon2-cffi==25.1.0`. `audio` adds librosa/soundfile; `dev` adds pytest/pytest-asyncio. Frontend packages are in package.json/package-lock.json.

```bash
brew install python@3.12 node
cd backend
python3.12 -m venv .venv
.venv/bin/python -m pip install --upgrade pip setuptools wheel
.venv/bin/python -m pip install -e ".[dev,audio]"
```

Use explicit `.venv/bin/python -m ...` from backend. Copied activation scripts/executable entrypoints may reference the original checkout; recreate the environment if its interpreter is unusable.

## Current local MLX base preview

Recorded versions: MLX **0.32.3**, MLX-LM **0.32.0**. Future upgrades require a new evaluation label. If the training environment is missing:

```bash
cd backend
python3.12 -m venv .venv-train
.venv-train/bin/python -m pip install mlx==0.32.3 mlx-lm==0.32.0
```

### Terminal 1: model

This uses the pinned model already cached on this Mac. Another machine needs the same revision in its own local directory. No model download was performed during this documentation update.

```bash
cd backend
.venv-train/bin/python -m mlx_lm.server \
  --model /Users/utkarshrv/.cache/huggingface/hub/models--unsloth--gemma-4-E4B-it-UD-MLX-4bit/snapshots/549bd405037d98ba91de026f851569932fd73d3b \
  --host 127.0.0.1 --port 8080 \
  --max-tokens 500 \
  --prompt-cache-size 4 --prompt-cache-bytes 536870912 \
  --prefill-step-size 512 \
  --decode-concurrency 1 --prompt-concurrency 1 \
  --chat-template-args '{"enable_thinking":false}'
```

No adapter is loaded. The recorded server warns that its basic security is unsuitable for direct production exposure. This module invocation also emits a deprecation notice in the recorded version; it is the invocation used for the measurements. Keep one model resident on the tested 16 GB machine. These settings are from limited local trials, not a capacity guarantee.

### Terminal 2: API

```bash
cd backend
RORODJ_MODEL_PROVIDER=mlx \
RORODJ_MODEL_NAME=gemma4-base \
RORODJ_MLX_URL=http://127.0.0.1:8080 \
RORODJ_RUN_LABEL=private-beta-resumed-20261010 \
RORODJ_ENV=development \
RORODJ_AUTH_COOKIE_SECURE=false \
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1 \
  --proxy-headers --forwarded-allow-ips=127.0.0.1
```

MLX uses the server's `default_model`; the API model name is a reporting label. Use a new run label for a changed runtime/evaluation. The 9 October authenticated handoff was `private-beta-handoff-20261009`, API PID 38309/fingerprint `0c515d6993731fde`, one worker on loopback with then-retained model PID 78660 and Vite PID 78679. [Historical handoff launch/configuration/source hashes](backend/evaluation/private-beta-handoff-runtime-provenance-2026-10-09.json) matched disk and `/health`; its `/ready` reported one available slot/queue zero. All three processes were absent when continuing on 10 October. The same pinned model/settings were relaunched under `private-beta-resumed-20261010` with current model/API/frontend PIDs 8183/9016/8185 and unchanged API fingerprint `0c515d6993731fde`; fresh health/readiness/model inventory/web checks returned 200, active 0/available 1/queue 0. [Resumed runtime evidence](backend/evaluation/private-beta-resumed-runtime-2026-10-10.json) records the recovery; prior tests, builds, latency and the full native UI acceptance set were not rerun. Only the API was restarted for the targeted native outage/reconnect check (initial PID 8184 → current 9016); model/frontend remained running. On 10 October, recovered Device Hub controls verified native sign-in/owned history, the idle-API outage error “Could not connect to the server.” and recovery after tapping “Connect and check sign-in”: the same 10-second answer and expanded verified calculation returned. This is actual accessibility-control observation; screenshot capture remained blank, so no new visual, VoiceOver or physical-device acceptance is claimed. [native reconnect accessibility evidence](backend/evaluation/private-beta-native-reconnect-ax-2026-10-10.txt). The frozen benchmark was `private-beta-final-20261009`, PID 32004/fingerprint `400204e5abd7771b`; only summary UTC-date serialization changed afterwards. [Frozen launch](backend/evaluation/private-beta-final-runtime-provenance-2026-10-09.json) and the [report](backend/evaluation/private-beta-foundation-2026-10-09.md) retain that distinction. Initial `private-beta-foundation-20261009` / `81ab3f476d7d00ee` and historical `base-live-ios-final-20261008` / `3b09c0dda23b7895` remain separate evidence.

The HTTP-cookie exception works only in development with a loopback URL and actual loopback peer. Provision an account locally after startup applies migrations; no default account is installed:

```bash
cd backend
.venv/bin/python scripts/private_beta_admin.py create-user your-account-name
```

Passwords are prompted without echoing. Do not supply them as command arguments. The [security guide](SECURITY.md) defines expiry, revocation, explicit legacy ownership and backup/recovery. `backend/.env.example` contains reviewed non-secret controls, not evaluation credentials.

### Terminal 3: frontend

```bash
cd frontend
npm install
npm run dev
```

Open [chat/Studio](http://127.0.0.1:5173/) and [API docs](http://127.0.0.1:8000/docs).

## Alternative providers and retrieval

Fallback is a simple coach requiring no model server. Existing `.env` values may select another provider. For Ollama:

```bash
ollama pull qwen3:8b
cd backend
RORODJ_MODEL_PROVIDER=ollama RORODJ_MODEL_NAME=qwen3:8b \
RORODJ_AUTH_COOKIE_SECURE=false \
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Keyword retrieval is default. Optional semantic mode requires `nomic-embed-text` and an exported `RORODJ_RETRIEVAL_MODE=semantic`. Export `WEB_SEARCH=off` to disable web lookup. Web access can fail or return undated snippets.

## Database and migrations

The default database is `backend/data/rorodj.db` when launched from backend. Application startup always applies Alembic revisions, including `0002_message_sources`, additive `0003_message_tool_evidence`, `0004_accepted_chat_turns` and `0005_private_beta_identity`; `RORODJ_AUTO_MIGRATE` is retained only for configuration compatibility. New ownership is nullable for preserved legacy history. Old text/sources/evidence remain intact; no evidence or owner is fabricated. Back up existing data before schema changes.

The historical source-migration backup is under `backend/.refactor-backups/2026-10-05/`, preserving 672 then-existing messages. The separate 8 October evidence-migration backup is `backend/.refactor-backups/theory-grounding-2026-10-08/rorodj-before-evidence.db`. The 9 October consistent pre-auth backup is `backend/.refactor-backups/private-beta-2026-10-09/before-auth.db`, protected 0600 in a 0700 directory. Every baseline column digest for 542 sessions/1,228 messages/35 accepted turns matches after migration 0004→0005; all 542 legacy owners remain null. See [preservation](backend/evaluation/private-beta-migration-preservation-2026-10-09.json), [SECURITY](SECURITY.md) and [NEXT_STAGES](backend/NEXT_STAGES.md). The admin CLI provides no-overwrite online backup, isolated restore verification and reviewed ID/version mapping. The [post-auth restore drill](backend/evaluation/private-beta-restore-preservation-2026-10-09.json) matched every table/column at its capture (557 sessions/1,252 messages/47 accepted turns/two users/ten auth-session rows) and retained exact original-record digests; the restored file was never served.

## Recorded checks and optional commands

9 October private-beta full backend run: **882 passed, 48 warnings in 21.31 seconds**, including the UTC-date regression, recorded in [the handoff suite log](backend/evaluation/private-beta-backend-handoff-2026-10-09.txt). Earlier 881/48/21.05-second acceptance remains a separate log. [Final web auth/evidence/notation/build checks](backend/evaluation/private-beta-frontend-handoff-2026-10-09.txt) and standard ad-hoc signed [Simulator](backend/evaluation/private-beta-ios-keychain-build-2026-10-09.txt)/[Catalyst](backend/evaluation/private-beta-catalyst-keychain-build-2026-10-09.txt) builds pass. The [report](backend/evaluation/private-beta-foundation-2026-10-09.md) separates real Swift APIClient authentication from actual native Keychain/UI acceptance and retains the original unsigned-build failure. [Controlled latency analysis](backend/evaluation/private-beta-latency-analysis-2026-10-09.md) reports nine completed transactions, including two calculation fallbacks, rather than nine semantic passes. Historical **747/57/6.20 seconds**, grounding **595/41/6.87 seconds** and craft **368/27** remain separate earlier checks. The earlier web/Simulator UI proof is in the [previous 9 October report](backend/evaluation/live-ios-ui-2026-10-09.md), not relabelled as authentication acceptance. Commands for new checks:

```bash
cd backend
.venv/bin/python -m pytest -q
```

```bash
cd frontend
npm run build
```

Final web checks after the URL-restoration fix pass: auth transport/URL hints, evidence, all 42 notation fixtures with streamed prefixes/inert rendering, and build (1,610 modules, 1.32 s; existing Scene3D chunk warning). [Client/source/dist fingerprints](backend/evaluation/private-beta-frontend-fingerprint-2026-10-09.json) exclude configuration secrets/private content.

Pronunciation lookup requires pinned `cmudict==1.1.3`, included in backend dependencies. Local lookup needs no external dictionary service; the five RP entries and licence notices are packaged. Frontend `npm run test:notation` checks 42 shared cases and the actual safe renderer; `npm run test:evidence` checks the additive shared theory-evidence fixture. Swift parity/build commands are in the native guide. Calculations remain in the backend, not in either client.

For labelled synthetic evaluation only, `RORODJ_ENV=evaluation` plus `RORODJ_EVALUATION_CAPTURE_DIR` enables bounded private candidate traces for `grounding-eval-*` sessions. These are separate from saved chat and public responses; normal personal sessions are excluded. See [API contract](backend/API_CONTRACT.md) and [evaluation instructions](backend/evaluation/README.md).

See [evaluation instructions](backend/evaluation/README.md) for API captures. Tests/builds are not independent music-domain or release approval.

## Native iOS integration

See [ios/README.md](ios/README.md). Verified toolchain: Xcode 27.0 (27A266a), iOS 27.0 Simulator (24A434), simulated iPhone 18 Pro; deployment target is iOS 17+. Open `ios/LyricLab.xcodeproj` and use its shared LyricLab scheme. The local Simulator uses `http://localhost:8000` and the explicit development loopback exception; native credentials are stored through Keychain, not UserDefaults. Actual signed Simulator sign-in/same-namespace process relaunch restored Keychain auth/owned sources without a password. Direct calculation, no-save Stop, second-account isolation and controlled expiry/relaunch clearing also pass. Web restoration/refresh matches the native-created 10-second answer/evidence. Actual native outage/reconnect was observed through Device Hub controls on 10 October as recorded above, with blank screenshot captures retained. Catalyst Keychain runtime and full accessibility/device acceptance remain unverified. Actual `accessibility-large` text category/composer and ordinary software-keyboard safe area were observed. VoiceOver activation/focus was seen; full reading order and critical workflow acceptance remain pending in the report. A physical phone requires an approved reachable trusted HTTPS API plus available signing/device setup. No public binding, Apple account change or distribution was performed.

Simulator and Mac Catalyst verification now uses standard ad-hoc signing, `CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=-`; exact commands are in the iOS README. The earlier unsigned build compiled but actual native login failed at Keychain storage, revoked its newly issued credential and displayed a safe error. Keep that failed check; do not use compile-only unsigned success as secure-storage proof. Simulator ad-hoc signing needs no Apple team and does not establish physical-device signing or Catalyst Keychain runtime acceptance. The official Simulator runtime was downloaded during the earlier native integration. Existing model generation settings remain unchanged. A synthetic `--preview-session grounding-native-*` launch uses isolated preferences so verification does not replace the personal session.

## Ports and Compose

| Service | Port |
|---|---:|
| Frontend | 5173 |
| FastAPI | 8000 |
| MLX | 8080 |
| Ollama alternative | 11434 |

`docker compose up --build` starts API/frontend and persistent database storage. The model remains a host service. This is a development configuration; website hosting/backend serving for roromusic.de still needs a deployment design.

## Live search and native setup — 8 October update

The default is `RORODJ_SEARCH_PROVIDER=ddgs`, using only the DuckDuckGo backend. See [SEARCH_PROVIDERS](backend/SEARCH_PROVIDERS.md) for bounded fetching, reviewed domains, cache/rate policy, actual successes/empty results and primary provider terms. Optional Brave requires server-only `RORODJ_BRAVE_SEARCH_KEY` and `RORODJ_BRAVE_SEARCH_RIGHTS_CONFIRMED=true` after independently confirming the applicable agreement; no live Brave credential/account was configured. Do not put provider keys in web/iOS or assume a free plan grants storage/AI evaluation rights. No Google integration is claimed.

Startup applies additive migration `0005_private_beta_identity`. Requests still support an optional accepted-turn UUID for the same logical dispatch, but private routes now require authentication. See [shared API](backend/API_CONTRACT.md) for ownership/replay/error semantics. Keep the API/model on loopback until an explicitly approved trusted HTTPS configuration is activated. [Inactive staging/Caddy examples](deployment/private-beta/) and [SECURITY](SECURITY.md) give the concrete path; placeholder domains are not working endpoints. Native setup and device prerequisites are in [iOS README](ios/README.md).

## First useful response target — 20 October local handoff

Measure actual Send/Enter to meaningful, validated browser-visible text for every accepted request in the representative workload. Arbitrary first text, progress and failure replies do not qualify. Preserve hard/audio/lyric buffers, one correction maximum, required context, pinned model/settings, auth/privacy/history/citations/audio, Stop/steering and atomic persistence.

**HOLD/unmet.** Fresh ordinary browser first text28.127s/full31.842s; provider first content27.903s. The new narrow renderer reads authorized source duration, rate, channel count, sample peak/RMS with explicit stereo scope, never legacy/downmixed heuristics. Mixed interpretation/unsupported formats remain normal routing; shared validation and final owner/expiry/session/version checks remain. Actual new audio replies2.571s/2.919s including upload; existing-analysis reads0.298s/0.241s, zero inference/retry. First max50word result accepted; no-rule audio results retain unchecked quality with buffering. No general latency or semantic pass.

Backend1577passed/1skip/87warnings and78focused new regressions; frontend source unchanged today, retained19October1035website passes/69skips and3types/builds/lint. All5new accepted turns matched history/evidence; owner200with exact content, unrelated404/guest401, stereo restored after refresh. Fresh backups preceded fixture creation/cleanup. Only2new accounts/grants, their owned data and2synthetic WAVs removed;18original website credentials/emails and1952original SQLite rows unchanged, original media untouched. Old sessions401/no-store and browser sign-in verified. [Current report](backend/evaluation/copilot-first-useful-report-2026-10-20.md), [sanitized receipt](backend/evaluation/first-useful-audio-facts-2026-10-20.json).

One separate feasible title request measured a natural correction:15.161s initial +2.831s correction, still rejected at18.013s/0savedmessages. This is not browser acceptance; both nativeitems terminal. FreshquietCPU23.346%failed15%threshold, while logicalpaging0.428MiB/s passed its1MiB/s limit. Quiet-host acceptance, successful-correction distribution, independent musical review and physical devices remain unverified;19October failed quiet windows and direction failure are retained. Test a quiet compatible inference host with the exact model/settings next.1vCPU/2GiB/70GiB does not establish AI or40–50k capacity. No production services, purchases, training, commits or deployment. `upload-ready/` remains stale/HOLD.


### Awaiting the user's quiet-window ready signal

A later10.119s observation passed6.881%CPU, but the10.078s post-preparation window failed34.756%CPU and493,060,096logical swap-page bytes.26browsercases were declared but0submitted/0generations; no new latency pass. UserwillmakeMacquietandtellwhen. Waitforreadysignalbeforebenchmarkgeneration. Unused2accountfixture andownWAV removed, originals preserved; preview/modelrunning. [Receipt](backend/evaluation/first-useful-host-readiness-2026-10-20.json).


### 21 October 2026 — approved chunk experiment resolved

The user authorized local prompt chunks from 512 to 256, keeping 256 only after full acceptance. Four direct requests completed safely; warm first provider text of 0.168 s versus 0.741 s is a small-sample observation, not a browser SLO. Both host preflights failed, leaving all 26 website cases unexecuted. Therefore 256 was not retained: exact 512 argv/environment restored and readiness verified. No other model/decoding/validation change was made by this experiment. All 43 offline helper tests pass.

Original accounts, conversations and media are preserved; one normal authority-verified session-expiry renewal is documented separately. The 20-second website acceptance gate remains unmet/unverified. Final API runtime differs from earlier dated evidence; previous suite/build results retain their dates. No repeated quiet-window loop or alternate hardware is assumed available. [Experiment and limitations](backend/evaluation/copilot-prefill-experiment-2026-10-21.md).

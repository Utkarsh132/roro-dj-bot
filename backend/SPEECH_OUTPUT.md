# Local spoken answers

Updated 28 November 2026. Speech is an optional output of an already accepted and saved assistant answer. It does not change Gemma, regenerate the answer, append another chat turn, consume another language-model admission or enable microphone input/transcription. Displayed and stored text remains the source of truth.

## Use Lyric Lab

1. Sign in through the website and open **Lyric Lab**.
2. Select **Speech** and pick one of the two voice icons. New accepted replies can play automatically. If the browser blocks autoplay, use the displayed Play control.
3. While a reply is speaking, the composer's Send button becomes Pause. After pausing, use **Resume** beneath the waveform or send a new request. Starting a new request stops the previous speech. The adjacent Stop button can cancel speech entirely.
4. In **Text** mode, open **Playback settings** to opt into spoken replies or play a saved answer individually. Restoring a conversation does not automatically play audio.

The waveform follows the audio being played. The website session, message ownership and Copilot policy still govern access. An unavailable speech worker leaves the text reply usable.

## Engine and pinned assets

| Item | Selected value |
|---|---|
| Engine | `kokoro==0.9.4`, Kokoro-82M v1.0 |
| Model repository | `hexgrad/Kokoro-82M` |
| Model revision | `f3ff3571791e39611d31c381e3a41a3af07b4987` |
| Weights SHA-256 | `496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4` |
| RORO Female | `af_heart`, voice SHA-256 `0ab5709b8ffab19bfd849cd11d98f75b60af7733253ad0d67b12382a102cb4ff` |
| RORO Male | `am_michael`, voice SHA-256 `9a443b79a4b22489a5b0ab7c651a0bcd1a30bef675c28333f06971abbd47bd37` |
| Synthesis | American English, CPU, fixed speed1.0; distinct pretrained voice packs |
| Output | Mono24,000Hz PCM16 WAV |

These are neural voices, not a pitch-shifted duplicate or prerecorded response library. Model/voice/configuration/documentation hashes and download origins are in [speech-assets.json](speech-assets.json). Requirements and transitive versions are pinned in [requirements-speech-local.lock.txt](requirements-speech-local.lock.txt). Tested worker interpreter: Python3.12.14 on macOS ARM64. Relevant installed versions include Misaki0.9.4, Torch2.15.0, Transformers5.24.1, spaCy3.8.18, en_core_web_sm3.8.0, phonemizer-fork3.3.2 and espeakng-loader0.2.4. Other OS/architecture combinations have not been certified by these measurements.

## Fresh isolated installation

Do not install TTS into the working Gemma/MLX environment. Choose a new dedicated directory. The installer creates only its own `tts-env`, downloads the selected pinned assets, retains documentation/license files and records installed versions in `setup-receipt.json`. No synthesis request runs pip or downloads model assets.

```sh
cd backend
.venv/bin/python scripts/setup_speech.py \
  --directory "$HOME/.local/share/roro-speech-v1"
```

The installer refuses an existing unmarked directory, symlinked runtime/internal asset paths, and a virtualenv that shares system site-packages. It verifies size/SHA-256 before atomic publication, recovers its own stale `.part` files, and locks concurrent setup attempts. Corrupt existing final assets are preserved and reported; use a fresh dedicated runtime rather than overwriting another environment. Caller `PIP_TARGET`, `PIP_PREFIX`, Python search paths and pip configuration cannot redirect this installation into the working model. The dependency index is explicitly PyPI; the spaCy wheel has its own pinned official release URL/hash.

The hardened installer recovery/security checks use controlled download and pip fixtures; a second complete fresh installation was not performed during this review. Existing installed dependencies and real neural generation were checked separately.

## Configure the existing API launch

Keep all existing authentication, database, bridge, TLS, model and generation configuration. Add these variables only to the intended API process; this is not an instruction to start a second process on an occupied port:

```sh
RORODJ_SPEECH_ENABLED=true
RORODJ_SPEECH_PYTHON=/absolute/path/to/speech-runtime/tts-env/bin/python
RORODJ_SPEECH_ASSETS_PATH=/absolute/path/to/speech-runtime/assets
RORODJ_SPEECH_WORKER_PATH='/absolute/path/to/checkout/backend/scripts/speech_worker.py'
```

The API launches the worker privately with the equivalent argv:

```text
<speech-python> -u <speech-worker-path> --assets <speech-assets-path>
```

JSON-lines requests and WAV bytes travel through inherited pipes. Do not expose or independently host the worker. Keep **one API process and one active CPU synthesis job, with zero speech queue**. The current speech permit/cache/rate state is process-local; multiple API replicas are not covered by a global synthesis-capacity guarantee. PyTorch intra/inter-op threads are set to one; CPU-only operation is not an OS-level CPU quota.

Defaults in [.env.example](.env.example) keep speech disabled. Per-job synthesis deadline180 seconds, chunk deadline45 seconds, per-owner create limit10/minute, cache TTL900 seconds, cache maximum16jobs/64 MiB, per-job maximum32 MiB. Audio is transient private memory and served with no-store headers. Cache identity includes owner, saved answer/content and session version, voice, asset manifest and formatting version. Repeated owned-answer requests can reuse exact generated audio; unrelated accounts cannot.

The server loads accepted text by an owned saved message/turn ID, rather than trusting browser-supplied answer text. Speech preparation currently accepts at most16,000 input characters. Formatting v3 uses an initial chunk target200 characters and subsequent maximum320 characters. The formatter and API enforce additional prepared-text/chunk/byte bounds; exceeding a bound fails speech explicitly while retaining the complete written answer. No shortened audio summary is substituted.

## Preparation and coverage boundaries

The deterministic formatter handles headings, lists, tables, citation labels, music notation and numeric units. Source URLs are not recited as raw Markdown. Code is rendered literally; Kokoro pronunciation/speed markup and SSML-like syntax from answer text are neutralized. No model rewrites the answer for speech. Current table-ratio handling distinguishes explicit ratio labels from timestamps.

English-only means the chosen voices/phonemizer are English. Clear non-Latin scripts are rejected politely; accented Latin names remain allowed. Reliable identification of every Latin-script language is **not** implemented, so an all-Latin non-English answer may not be automatically detected. Musical names, abbreviations, unusual symbols and code can still need pronunciation review. The feature reads lyrics as speech; it does not sing them.

The worker verifies grapheme/token coverage and <=510phonemes per model segment before direct inference. It checks finite non-silent PCM and decoding bounds. Those are structural/programmatic checks: they do not prove that every word is audibly intelligible or that a voice sounds natural. Owner listening approval and real-device/browser evaluation remain separate.

## Measured local synthesis, not a latency promise

The retained r2 cohort used formatting v2 (first200/max320), sequential CPU synthesis, both voice packs and no simultaneous Gemma generation/frontend build. Current v3 adds a narrow table-ratio pronunciation fix; the v2 recordings remain historical measurements and were not relabeled as newly generated v3 audio.

| r2 long structured sample | Female | Male |
|---|---:|---:|
| First generated chunk, warm worker | ~1.93s | ~2.20s |
| Total synthesis wall time |18.595s |19.639s |
| Generated audio duration |107.575s |114.250s |

Cold startup is slower; the earlier short-pair probe observed roughly16 seconds including initialization. Browser playback/autoplay delay is separate from these worker measurements. The first generated chunk is not necessarily the first browser-played sample. This cohort did not measure complete browser gap behaviour.

R2 sampled peak worker RSS was2,279,968 KiB (2,226.5 MiB). A separate macOS footprint report records2,041,793,200 bytes current physical footprint and3,224,096,200 bytes lifetime physical-footprint peak. These are different accounting measures; the sampled RSS peak is not the complete physical-memory peak. Gemma stayed resident with its original settings and was mostly paged out during the cohort. Safe simultaneous generation performance has **not** been established by these sequential results.

The detailed benchmark records are kept in the owner’s local evidence store. These measurements do not certify listening quality.

## Licenses and notices

The pinned official model card declares Apache-2.0; the checked Kokoro code license is Apache-2.0. The two selected voice rows and downloaded files match the pinned repository hashes; no separate additional license is listed for those two rows in the retained VOICES document. This records the publisher's declaration, not an independent audit of the underlying voice recordings.

Preserve downloaded `LICENSE.kokoro`, `README.md` (including attribution), `VOICES.md`, manifest and installed dependency license/notice files. Kokoro/Misaki are Apache-licensed, spaCy and its English model report MIT, and other libraries include their own notices. **The whole dependency stack is not Apache-only:** installed phonemizer-fork3.3.2 declares GPLv3-or-later. The espeakng-loader0.2.4 wheel bundles the fallback library/data but did not provide a license field or license file in the inspected distribution. Upstream eSpeak NG publishes its own [COPYING](https://github.com/espeak-ng/espeak-ng/blob/master/COPYING).

Exact fallback-binary provenance, notice/source availability and redistribution obligations remain unresolved for a future packaged/public release. Preserve the current installed files; do not declare distribution/license eligibility or silently remove/substitute that dependency. Local functional tests are not a legal-compliance certification. Official pinned sources: [model revision](https://huggingface.co/hexgrad/Kokoro-82M/tree/f3ff3571791e39611d31c381e3a41a3af07b4987) and [Kokoro code license](https://github.com/hexgrad/kokoro/blob/dfb907a02bba8152ca444717ca5d78747ccb4bec/LICENSE).

## Disable speech independently

For this browser, turn off **Speak new answers** and use **Stop audio**. Written chat remains usable; historical speech still requires an explicit Play action. For server-wide disable, set `RORODJ_SPEECH_ENABLED=false` in the reviewed API launch and refresh only that API process under the normal local lifecycle. Do not stop/reconfigure Gemma. Do not change microphone/transcription settings. No production, DigitalOcean, Git remote or sealed package changes are part of this feature.

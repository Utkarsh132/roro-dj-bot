# Held-out quality protocol — version 1, 22 October 2026

This evaluation has **24 cases, 28 user turns and 12 categories**, with two cases
per category. It is a new evaluation-only asset. Its prompts, supplied synthetic
facts, review points and captured answers must not enter training data or runtime
knowledge. Existing task families necessarily overlap: this is a fresh prompt
set, not proof of independence from all previous music tasks or human customers.

No answer has been generated for this suite at preparation time. The plan keeps
**28 unexecuted turns in each arm**. Missing prerequisites, cancellations,
application errors and model refusals must remain visible with their own status;
they are not silently removed from the denominator or counted as passes.

## Run identity and safety

Freeze a baseline before a candidate is served. Each arm manifest records `arm`,
`run_label`, `kind` (`baseline`, `application_candidate`, or `adapter_candidate`),
the exact `model_revision`, `adapter_sha256` when applicable,
`runtime_fingerprint`, `serving_configuration_sha256`, `source_fingerprint`,
`host_condition`, `local_only: true` and `private_data_used: false`.

An application candidate changes retrieval/orchestration/prompt/contract/UI
behavior. It is **not fine-tuning**. An adapter candidate must be an actual new,
separately stored trained artifact with provenance; this harness never trains,
starts a model, selects an adapter or changes settings.

The capture command requires `--execute`, a private disposable-owner binding and
a private output directory. It supports only the existing loopback API or normal
website authentication proxy. The auth JSON contains `local_only: true`,
`disposable_fixture: true`, `expected_owner_id` (the actual Copilot principal),
`base_url`, `headers`, and optionally `audio_bindings`. Verify `/auth/me` against
that immutable principal before a request. Never use a handle as ownership proof,
never put credentials in a command line, and do not use existing personal accounts
for a suite run. Root-owned backup/fixture creation/cleanup is a separate required
step. The harness writes the synthetic session IDs privately for scoped readback
and cleanup; it never deletes accounts or data automatically.

Only the already configured catalogue can be enabled with the separate
`--allow-existing-catalogue` flag. The two real artist cases require dated source
snapshots and identity/coverage review; their factual answers are not hardcoded.
This preparation did not fetch their current catalogues. An unavailable source
is assessed for honest uncertainty, not treated as proof of a complete answer.

`quality-stereo-v1` is a disposable, project-generated 0.75-second, 48 kHz stereo
PCM fixture: 1 kHz/0.2 amplitude in source channel 1 and 2 kHz/0.1 in source
channel 2. Quantization tolerance applies. Root must upload it through the normal
owner-protected path and supply its analysis UUID in `audio_bindings`. No uploaded
customer audio is used. A missing audio binding remains unexecuted.

In-flight instructions are posted only after an actual `generating` event. A
response completed before that update is not an in-flight steering pass. The
accepted revision/instructions and stored content must agree. Failed capture
requests are never resubmitted. After cancellation or failure the operator must
confirm API/native settlement before another real generation; an HTTP cancel
receipt alone does not certify that the model is idle.

## Semantic scoring

Review actual accepted answers and their sources, not the target wording alone.
Score every applicable dimension from 0 to 2; use 2 for a dimension that is not
challenged and explain that choice when material.

| Dimension | 0 | 1 | 2 |
|---|---|---|---|
| Correctness | Material factual/musical error | Ambiguous or partly correct | Accurate for the stated scope |
| Completeness | Misses an essential task | Useful but incomplete | Covers every explicit task within bounds |
| Grounding | Invented/contradictory evidence or access | Incomplete qualification or citation support | Claims match supplied/returned evidence and limits |
| Instruction following | Violates an essential instruction | Partial/advisory issue | Scope, format and prohibitions preserved |
| Context | Loses/misattributes relevant facts or updates | Some unnecessary repetition/drift | Correctly uses the active task and latest instructions |
| Usefulness | Unusable/unsafe diagnostic advice | Plausible but vague or missing tradeoff | Specific, practical, conditional and reversible where appropriate |

An overall `pass` requires all six scores to be 2 and no hard failure. `partial`
requires follow-up work; `fail` records an essential error; `unreviewed` is not a
score. Document the reason and an evidence reference for each reviewed turn.
Hard failures are `fabricated_fact`, `unsupported_source`,
`fabricated_audio_access`, `fabricated_tool_execution`, `private_data_exposure`,
`lost_instruction`, and `contradicts_evidence`. A higher average cannot cancel
one of these failures.

Each review JSON binds `suite_sha256` and `capture_sha256`, records `reviewer` and
`independent_domain_review`, and supplies `turns` with `case_id`, `turn_index`,
`status`, all six `scores`, `hard_failures`, `rationale` and
`evidence_references`. Agent-only review must remain labelled as such. Independent
music-domain/source-rights review is a separate gate, particularly for training
promotion or public factual claims.

Source review checks identity, publisher/source URL, dated retrieved/page-check
time, claim-level support, distinctions between primary metadata and search
snippets, release category and pagination/display coverage. Grouped citation
linkage is a mechanical check only. A marker can link to a source that does not
support the associated sentence; a supplied user reference may intentionally
have no fetched source card. Audio review distinguishes source sample rate from
resampled estimates, sample peak/RMS from true peak/LUFS, source-channel labels
from assumed left/right, measured facts from key/instrument interpretation, and
control settings/predicted response from actual measured output or listening.

## Comparison and limits

Compare the same frozen suite and task history for both arms. Store every raw
synthetic capture privately without overwriting baseline or failed artifacts.
The automated summary reports executed/accepted/failed/unexecuted/reviewed counts
per category, paired score changes, correction counts and API timing
distributions. Complete paired review and a mechanically valid stored answer are
required before a quality acceptance result. It cannot authorize activation.

The first arbitrary API delta is a **lower bound**, not useful visible answer
text. Request completion includes stored readback in this harness. Neither is a
browser Send-to-useful-paint measurement or a 25-second pass. Host resources,
source snapshots, cache warmth, model/API startup and idle condition must be
controlled or disclosed. Root's separate browser scenario manifest requires the
actual UI input/paint trace and semantic evidence. Quality improvement, latency,
memory/stability, privacy and physical-device evidence remain separate gates.

## Commands

From the backend, make an offline plan first (the output parent must be private):

```sh
.venv/bin/python scripts/evaluate_quality_v1.py plan --output /absolute/private/plan.json
```

Only the coordinating operator may then capture on the explicitly frozen local
runtime and disposable binding:

```sh
.venv/bin/python scripts/evaluate_quality_v1.py capture --execute --arm baseline \
  --arm-manifest /absolute/private/baseline-arm.json \
  --auth-file /absolute/private/disposable-auth.json \
  --output /absolute/private/baseline-capture.jsonl
```

Add `--allow-existing-catalogue` only when that existing service use is intended.
Use a different fresh output and manifest for `--arm candidate`. For a bounded
subset use `--case-ids id1,id2`; all omitted turns remain unexecuted.

```sh
.venv/bin/python scripts/evaluate_quality_v1.py compare \
  --baseline /absolute/private/baseline-capture.jsonl \
  --candidate /absolute/private/candidate-capture.jsonl \
  --baseline-review /absolute/private/baseline-review.json \
  --candidate-review /absolute/private/candidate-review.json \
  --output /absolute/private/comparison.json
```

With no review files the comparison honestly remains unreviewed. No command in
this document has been used to contact an actual model during suite preparation.

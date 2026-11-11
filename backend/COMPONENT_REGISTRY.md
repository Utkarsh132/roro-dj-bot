# Implemented component inventory — 10 October 2026

[Machine-readable inventory](app/component_registry.json) describes the existing application components and preserved historical text adapters. [Registry service](app/services/component_registry.py) reports state and attributes accepted responses. It is an inventory and routing policy, not a model loader or an active ensemble.

The local text serving choice remains the Gemma base through MLX, pinned to `549bd405037d98ba91de026f851569932fd73d3b`, without an adapter. Temperature 0.3, maximum 500 output tokens and the inspected model-server cache/concurrency/prefill settings remain unchanged. One text provider generates a request. Pronunciation, supported theory, source retrieval, set planning and bounded audio DSP contribute only when selected for the task. Speech/singing transcription, stem isolation, instrument recognition, melody extraction, full-track generation and audio-model perception have no registry entries because no implementation exists.

State terms are independent:

| Term | Meaning in this implementation |
|---|---|
| Registered | A server-owned entry exists for implemented code or a preserved historical artifact. |
| Installed | Local dependencies/artifact inventory exist; model inventory has its stated inspection date. |
| Available | Enabled, installed and, for the selected provider, the existing readiness probe succeeded. |
| Loaded | Unknown (`null`) for remote-served models without weight attestation. Provider readiness is not proof of a specific loaded revision/adapter. Non-model services are not resident model weights. |
| Selected for this request | `ChatResponse.components` records actual accepted generation/application/evidence contributions. The inventory itself has no selected request. |
| Experimental | Historical adapters remain experimental; this does not grant serving/promotion permission. |
| Approved for serving | Local preview scope only, when recorded. It is not release eligibility, a license compliance verdict or independent music-expert approval. |

The base snapshot's configuration, model card and index hashes were inspected on 10 October and recorded in the JSON. Its model card declares Apache-2.0; the historical provenance references the official Google license. Distribution/compliance review remains pending. Full runtime model launch/weight fingerprints are captured by the dated runtime report, independently of an API provider label.

All six historical adapter final files and configuration hashes were read without changing them. The `v5-history` record links its existing provenance with pinned base revision, dataset hashes, seed/config, inherited template overlap and incomplete license review. Earlier adapters lack equivalent revision/dataset provenance; those gaps remain explicit. `v3` and `v4` final binaries have the same inspected hash; this inventory preserves that fact without inventing a cause. Historical adapters are disabled and cannot be enabled by this registry. No new model, training run, weight download, adapter loading or promotion occurs.

`RORODJ_DISABLED_COMPONENT_IDS` is a server-only, comma-separated allowlist for disabling implemented specialist routes: `pronunciation.reference`, `theory.calculator`, `audio.dsp`, `retrieval.knowledge`, `retrieval.web`, `plan.set`, `workflow.lyrics`. Unknown IDs, adapter IDs and paths fail configuration validation. This control cannot change models, supply paths or raise resource limits. Disable/re-enable the same implemented component through administrative configuration and API restart; ordinary base chat/auth/history remain available. Turning off web verification produces the existing honest evidence limitation for fresh factual requests. Previously accepted evidence remains restorable. No user-supplied instruction can mutate the inventory.

Accepted response provenance records stable component ID/version/role and evidence IDs only. It excludes credentials, paths, private prompts and rejected candidates. Rejected generation that falls back to application facts does not become an accepted language-model contribution. Only final cited web/KB cards count as cited evidence; selected pronunciation and owned audio evidence are separately attributable. New fields are additive, and old stored responses without them decode as empty lists.

Lyric guidance reuses the existing response contract: a bounded task-specific block identifies critique, scoped revision, original drafting or craft discussion. Permission/target selection follows scoped live instructions, including revision chains and explicit task changes. The latest accepted creative text and at most three bounded prior user directions appear as quoted data. No text is automatically replaced or truncated; bounded context only limits prompt repetition. Scene, voice, viewpoint, originality and usefulness remain semantic review concerns. Deterministic counting/permission/unchanged-target tests do not certify musical quality.

Training is not justified by the current deterministic/context/measurement gaps. This phase fixes those first and records held-out semantic results. No private conversation, recording or evaluation answer becomes training data. A future specialist or adapter experiment needs a documented unsupported capability/failure, current primary license/runtime documentation, permitted representative data and isolated resource measurements before registration or promotion.

# Shared response, live evidence and theory contract

Web and SwiftUI consume the same `/api/v1/chat`, `/api/v1/chat/stream` and `/api/v1/sessions/{session_id}` API. The backend computes music facts; clients display the saved answer and evidence without recalculation.

## Authentication and ownership

All private chat/session/audio operations require a validated credential. User identity comes from authentication, never a request-body owner ID. Invite-only provisioning/recovery is a local CLI described in [SECURITY](../SECURITY.md); no registration/admin/claim HTTP endpoint exists.

| Endpoint | Contract |
|---|---|
| `POST /api/v1/auth/login` | JSON `{username,password,client:"web"\|"native"}`; safe unified invalid-credentials error |
| `GET /api/v1/auth/me` | Validated identity/expiry and browser CSRF; does not return the existing bearer secret |
| `POST /api/v1/auth/logout` | Revokes current credential and clears browser cookie; `{logged_out:true}` |
| `GET /api/v1/sessions?limit=20&offset=0` | Owned summaries only, limit 1–50/offset 0–10,000 |

Auth responses contain `user:{id,username}`, `expires_at` (UTC ISO/RFC3339), `csrf_token`, `access_token` and `token_type`. Web receives a separate CSRF value with `access_token:null`/`token_type:null`; its opaque session is an HttpOnly/SameSite=Strict cookie. Native login alone receives `access_token` and `token_type:"bearer"`; `/me` returns `access_token:null`. The default absolute expiry is 12 hours; no refresh route exists. Credentials are client-bound: native bearer and web cookie sessions cannot be interchanged.

Web mutations require an exact allowed `Origin` and `X-CSRF-Token`; exact credentialed CORS permits intended origins only. HTTPS is required remotely, with only an explicitly enabled development loopback/actual-peer exception. Private responses are `Cache-Control:no-store`. Clients clear private state/active requests on logout, expiry and account change. Preview URL/session IDs are restoration hints only.

Owned list results are `{sessions:[{id,role,created_at,updated_at,message_count}]}`; summary timestamps carry an explicit UTC offset, including SQLite values that were stored without timezone metadata. Existing GET returns `{profile,messages}`, with saved sources/tool evidence; DELETE returns `{deleted:true}`. Missing, foreign and unowned private GET/DELETE use identical `404 {detail:"Session not found",code:"session_not_found"}`. Chat can create a missing ID owned by the authenticated account; a colliding foreign/unowned ID is rejected. Full-history GET is currently not message-paginated; recent model context remains bounded to 20 messages.

Authentication/rate accounting, ownership preflight and synchronous admission run in that order before stream headers. Denied chat ownership probes consume the authenticated user quota but never reserve expensive-work capacity; invalid audio formats likewise consume the user quota. Repository acceptance revalidates credential expiry/revocation/disabled account and ownership in the same transaction as version/messages/evidence/replay. Revocation before acceptance prevents a save; revocation after a completed commit does not erase the accepted turn. Audio revalidates identity before returning its result. Migration `0005_private_beta_identity` leaves preserved legacy owners null; explicit local reviewed-ID/version mapping is required to adopt them.

## Admission, body bounds and readiness

Defaults: 20 private requests/user/minute; 6 login attempts/actual-peer-IP/minute; two concurrent password hashes; one chat/audio request per user and globally; **zero waiting queue**. Controls are process-local and require a single API worker. Logout is exempt from the user rate limit. `Retry-After` accompanies rate/overload responses. Cancellation/failure releases work permits; an abandoned Argon2 thread retains its separate hash permit until completion.

General/JSON body size is 64 KiB with a 15-second receive deadline before parsing, including absent/chunked content-length. Multipart audio permits a 10 MiB file plus 64 KiB overhead. Decoded audio is at most 60 seconds/96 kHz/two channels; heavy analysis uses at most 22.05 kHz. The cancellable isolated audio worker has a 45-second deadline. The entire admitted expensive request has a 120-second deadline including correction. Unsupported codec/analysis boundaries fail honestly; no unbounded decoder fallback or durable job queue is implied.

`GET /health` reports API/configuration identity. `GET /ready` reports `api_alive`, `provider_reachable`, `model_ready`, `reason` and process `capacity` (`active`, `limit`, `available`, `queue_depth`, `queue_limit`, `request_timeout_seconds`). It is 200 only when inventory readiness and capacity are available, otherwise 503. The lightweight model-inventory probe caches for five seconds with a two-second network deadline; it never generates. Advertised readiness is not a warm-cache or next-generation guarantee.

| Category | HTTP / code |
|---|---|
| Missing/expired/revoked auth | 401 / `auth_required`; in-flight stream `auth_expired` |
| Cookie CSRF verification | 403 / `csrf_failed` |
| Ownership-safe session lookup | 404 / `session_not_found` |
| Body excess / receive timeout | 413 / `request_too_large`; 408 / `body_timeout` |
| Rate / active user request | 429 / `rate_limited` or `per_user_busy` |
| Global/hash/limiter capacity | 503 / `server_busy`, `login_busy`, `limiter_capacity` |
| Work deadline | 504 / `request_timeout`; same typed code after stream starts |

Preflight failures retain HTTP status rather than opening an NDJSON stream. Post-header failures are `{type:"error",code,message}` and never a successful `done`. Public errors do not echo login passwords, private request bodies or stack traces. Existing provider/constraint/storage/conflict categories below remain distinct.

`ChatResponse.tool_evidence` is an additive list of `TheoryResult` objects. Each restored message also has `tool_evidence`; legacy messages have an empty list. Clients tolerate an absent optional field. The authoritative schema is `app/theory_evidence_models.py` and the generated OpenAPI schema at `/docs`.

| Field | Meaning |
|---|---|
| `id` | Turn-local identifier, such as `th1` |
| `operation` | `chord_tones`, `scale_notes`, `chord_membership`, or `duration` |
| `status` | `success`, `unsupported`, or `clarification_needed` |
| `inputs` | Normalized JSON inputs; pending results retain attributable missing-input context |
| `output` | Computed JSON values; exact rationals use `{numerator, denominator}` |
| `units` | Field-to-unit mapping; tempo beat units and quarter-note equivalents remain distinct |
| `assumptions` | Explicit working assumptions |
| `supported_scope` | Calculator limitations |
| `tool_version` | `rorodj-theory/1` |
| `display` | Backend-rendered factual text, also shown in both clients' calculation disclosure |
| `clarification` | Optional focused question for an unresolved input |

For example, a duration result for eight bars of 3/4 at 90 quarter-note BPM has `total_quarter_notes = {numerator: 24, denominator: 1}` and `total_seconds = {numerator: 16, denominator: 1}`. A JSON value is not verified merely because it exists: only a successful result represents a computed fact.

## Supported operations and bounds

Chord spelling delegates to the existing major/minor/diminished/augmented/suspended and supported seventh-chord functions. Theoretical letter spelling is retained, including necessary double accidentals. Slash chords, inversions and unsupported extensions are explicitly outside this evidence calculator. A bare ambiguous root needs a chord quality. Membership checks every chord tone by pitch class against major or **natural minor**, with per-note, root and whole-chord results. Harmonic/melodic minor is not silently substituted.

Duration arithmetic uses exact rational values: quarter-note equivalents per bar are `numerator × 4 / denominator`; quarter-note seconds are `60 / (BPM × quarter-note equivalents per tempo beat)`. Supported tempo units are quarter, half, eighth, sixteenth, dotted quarter/eighth/half. Meters have numerator 1–32 and power-of-two denominator 1–64. Bar counts must be positive and at most 100,000; BPM must be 1–1,000. Supported fractions and decimals retain precision. Fractional seconds display the exact fraction plus an explicitly approximate three-decimal value.

Missing meter or BPM produces one focused question. Simple-meter unspecified BPM units use a labelled quarter-note assumption. Compound meters require an explicit tempo unit; the denominator never establishes it. Invalid, conflicting or unsupported inputs do not become verified results. Collection is bounded to six results and an 8,000-character request. Quoted/fenced/reference values are excluded unless they are clearly governed musical operands. Short follow-ups use recent stored pending evidence, not arbitrary old numbers or inferred preferences.

## Assembly, validation and correction

Simple supported facts and clarifications can return directly. Combined/explanatory tasks receive a compact authoritative evidence block before model generation. The backend renders the factual content and appends the model explanation. Whole-answer format limits apply to the assembled answer.

Grounding checks cover scoped explicit time/beat claims, equivalent seconds/minutes/timecodes, correctly labelled rounding, chord-tone lists and added tones, whole/per-note membership, and promotion of unresolved results. Unrelated layer counts and clearly scoped creative suggestions are excluded. This is not certification of arbitrary prose, harmonic transitions, all referents or creative usefulness; actual explanations require semantic review.

Evidence-bearing candidates are buffered until completion, validation and saving. An invalid explanation gets **at most one** ephemeral correction with the authoritative evidence and specific violations. Neither rejected text nor repair instructions enter conversation history. If the second explanation still contradicts evidence, a validated facts-only answer states the explanation limitation; `quality.status` is `fallback`, with retry count and reason IDs. If hard bounds cannot be satisfied, normal HTTP 422 / typed NDJSON constraint failure applies without saving a turn. Provider outages remain HTTP 502 / outage events; incomplete output, cancellation and version conflicts retain their separate handling.

Progress events remain preparation, optional retrieval, generation, validation, correction and saving. Ordinary unconstrained answers retain incremental streaming. Performance adds numeric `theory_ms` alongside preparation/generation/validation/correction/persistence/total timings. MLX additionally records numeric `prompt_chars`, `prompt_messages`, provider token/cache counts where available, `provider_first_content_ms`, `provider_stream_ms`, `provider_content_to_end_ms`, `provider_output_chars` and `provider_completion_tokens_per_second`. First provider content includes preparation/queue/prefill effects that the provider does not separately expose; it is not a pure prefill measure. Content-to-end/token rate is an observed proxy, not an asserted instrumented decode phase. Public responses contain no rejected candidates or stack traces.

Accepted user/assistant messages, source cards, profile/version update and tool evidence are saved in one version-checked transaction. Migration `0003_message_tool_evidence` adds an empty-array JSON column, preserving old text and sources without fabricating evidence.

Synthetic evaluation can explicitly enable bounded private candidate traces with `RORODJ_ENV=evaluation` and `RORODJ_EVALUATION_CAPTURE_DIR`. Only `grounding-eval-*` and `live-eval-*` synthetic requests are captured; normal conversations are excluded. Traces contain at most 16,000 characters per candidate, are not public API fields, and do not alter stored chat. This mode is for the labelled evaluation, not a production conversation logger.

## Accepted-turn replay and errors

`ChatRequest.client_turn_id` is an optional UUID. Web/native generate one per logical dispatch; legacy requests remain valid without it. Reuse the same session/key/payload only when recovering the same request. The server hashes canonical request fields (including role, web and Studio, excluding the key) without logging them. A saved identical key returns the accepted reply/sources/evidence/quality with `performance.idempotency_replay=1`, no lookup/model/save. Different payload reuse is HTTP409 or NDJSON `code=session_conflict`. New Send is a new intended turn; clients do not automatically resend or pretend an unsaved partial message was accepted.

Migration0004 stores the accepted response atomically with both messages/profile/version. Concurrent same-key completion accepts one turn; the other reads that accepted result after its save conflict. Separate concurrent requests still obey optimistic versions. Cancellation is checked before persistence; a disconnect at the commit/completion boundary can leave an accepted turn, so restore or replay its existing key rather than creating another UUID. Migration0005 scopes the conversation, accepted replay and version checks to its validated owner. IDs are idempotency, not ownership/authentication. Web/native can restore that same account's owned data; the local API/model remain loopback-only.

Cached response timing fields were recorded before its original transaction; `persistence_ms` there is zero, and replay_ms describes the replay. The original streamed response updates persistence/total/first-text after commit. Do not treat replayed original generation durations as work performed again.

Stream failures have typed codes: `response_constraint_failed`, `provider_unavailable`, `session_conflict`, `storage_unavailable`. Constraint failures include rule IDs/retry count/request ID; rejected text/private prompts/stack traces remain absent. HTTP counterparts remain422/502/409/503. Stop/failed provisional client messages are removed; accepted history is authoritative.

## Live evidence fields

Source cards retain existing fields plus optional provider/source_kind/search_excerpt/page_excerpt/page_status/page_checked_at/search_retrieved_at/modified_at/modification_date_source/event_at/event_date_source. Fetched page evidence is distinct from discovery/meta excerpts. Explicit publication, modification, event and check times are never substituted. Only accepted used web/grouped-KB markers select saved cards, including licence/provenance. Old absent fields decode safely in both clients.

Optional response retrieval metadata gives provider/attempted/status/cache_status/result_count/verified_count/used_source_count/failure_category/verification_outcomes. Numeric performance adds search_ms/page_verification_ms. Public queries use scoped lookup clauses; source-bound follow-ups use only the latest accepted public page title, never private user history. Fresh tasks buffer candidates and use existing one-correction validation; missing page support returns an honest application limitation while preserving independent theory/pronunciation/Studio facts.

Narrow live checks reject fabricated/unfetched citations, unknown URLs, unsupported explicit versions/publication dates and beta-to-stable promotion. They do not establish comprehensive latest coverage, arbitrary prices/allegations or semantic entailment of every claim. Provider publication verification means date/publisher evidence, not independent approval of all promised outcomes. See [provider/fetch policy](SEARCH_PROVIDERS.md).

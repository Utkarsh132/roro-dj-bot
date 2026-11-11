# Local website authentication for DJ Copilot

Implemented 11 October 2026. The website's registration, password verification,
recovery, sessions and account restrictions remain authoritative. DJ Copilot
does not issue a second browser login through the website adapter.

## Local configuration

Set an independent random key of at least 32 characters as
`RORO_DJ_BRIDGE_SECRET` in the website environment and
`RORODJ_WEBSITE_BRIDGE_SECRET` in the backend environment, with the same value.
It is optional for the website as a whole;
private copilot requests fail closed when absent. Do not reuse `AUTH_SECRET`,
publish the key through a client environment variable, or copy it into source.
The bridge forwards only to `http://127.0.0.1:8000` and is allowed only for local
website hostnames. No remote server or deployment is changed by this feature.

## Trust protocol

The website resolves `getAuth()` on every private proxy request and checks the
existing `x-roro-csrf` header on mutations. It then checks an uncached DB lookup
for the current user/session pair before forwarding. It relays no website
cookie, DJ cookie, browser bearer header, CSRF secret or password.

The headers are `x-roro-bridge-assertion` (unpadded base64url UTF-8 JSON) and
`x-roro-bridge-signature` (lowercase HMAC-SHA256 hex over the literal encoded
assertion header, with the shared key treated as UTF-8). Forward fields are:

```text
v: 1
iss: roro-website
aud: dj-api
sub: immutable website User.id
sid: immutable website Session.id
iat: integer Unix seconds
exp: integer Unix seconds, greater than iat and no later than iat + 30
nonce: random URL-safe value
method: HTTP method
path: canonical upstream pathname plus allowed query
body_sha256: SHA-256 lowercase hex of the exact forwarded body bytes
```

The backend performs fresh signed introspection through local
`POST /api/internal/dj/session`. Reverse assertions have exactly `v`, `iss`
(`dj-api`), `aud` (`roro-website`), `sub`, `sid`, `iat`, `exp`, and `nonce`.
Future issue times over five seconds and expired or overlong lifetimes are
rejected. The endpoint reads website DB state without requiring a browser
cookie. Live replies contain only `active`, `sub`, `sid`, `handle`, and the real
website `expires_at`. Missing, revoked, expired, deleted, suspended or
deactivated sessions return `active: false`. Signature/configuration/database
failures never return an active identity. Every reply is `no-store`.

A successful `active: false` reply (or a verified elapsed session expiry) is
definitive ended access and becomes HTTP 401. A timeout, unavailable service,
bad configuration or malformed proof becomes HTTP 503 with `auth_unavailable`
and a bounded retry hint. Unavailable verification never authorizes a private
operation and never implies that the website session was revoked.

A correctly signed and request-bound forward assertion whose short transport
deadline elapsed also returns `auth_unavailable`/503: it cannot prove that the
website session ended. Invalid signatures, malformed or incorrectly bound
forward claims, and replayed assertions remain 401 and fail closed. Used
nonces remain in the bounded replay cache for thirty seconds beyond their
assertion expiry. No identity mapping, conversation or accepted turn is created
from an expired transport assertion; the client must obtain a fresh proof.
If that bounded replay cache is full, fresh verification also fails closed as
`auth_unavailable`; known replayed credentials remain 401.

Only the verified immutable website user ID establishes the DJ owner mapping.
Names and email addresses are never ownership proof for old DJ accounts.
Existing DJ records are preserved and cannot become visible to a website user
through a matching display name.

## Streaming and sign-out

NDJSON is relayed incrementally, without an upstream content length or cookie.
Stop cancels the upstream reader and request. Active private requests re-read
the website session once per second and abort when revoked or DB validation
fails. A revoked NDJSON stream ends with a typed `auth_error`; the frontend
clears provisional/private content. The backend independently checks current
website authentication before saving an accepted turn.

An unavailable verification ends NDJSON with `type: error` and
`code: auth_unavailable`, rather than `auth_expired`. The embedded client cancels
private requests and pauses further operations until a successful fresh session
check. It keeps the same workspace mounted, retaining drafts, supplied Studio
controls and already accepted history. A visible retry notice remains until
verification succeeds. Confirmed logout, account switching and expiry still
clear private state. Retained client identity is never used as authorization.

Website logout revokes the DB session before removing browser cookies. If
revocation fails, logout reports a safe failure and retains browser state so
the user can retry, rather than claiming success while an active server session
still exists. Registration, recovery and account management use the website's
existing routes. Adapter DJ login/logout routes return 409 and do not create or
revoke independent DJ browser credentials.

## Bounds and tests

The adapter buffers request bodies to sign their exact bytes, bounded to 64 KiB
for chat and 11 MiB including multipart framing for audio. The DJ worker keeps
its stricter file/type/duration bounds. Slow body reads have a 15 second deadline.
Response streaming remains incremental. Audio analysis/UUID retrieval and
revocation are forwarded only through the authenticated endpoint allowlist.

Focused tests cover signed direction/path/body binding, expired/tampered
assertions, website-only identity, CSRF, credential/header isolation, revocation,
DB outage failure, incremental streaming, Stop, active-stream logout, chunked
upload bounds, multipart preservation and fail-closed website logout. These
tests use synthetic IDs/files and mocked services; browser and real database
checks are recorded separately in the dated integration diagnosis report.

Password recovery claims its single-use link/code, updates the password and
revokes website sessions in one database transaction. Hashing happens before
the write transaction. A failed password or revocation write rolls back the
claim; wrong-code attempts remain durable. Failure and simultaneous-use tests
exercise these boundaries with isolated transactional state.

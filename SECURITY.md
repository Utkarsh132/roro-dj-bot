# Private-beta security and recovery

Updated 9 October 2026. This documents the implemented local foundation, not permission to expose the Mac or a production security certification. The API/model remain on loopback. Dated checks, runtime fingerprints and remaining device/UI/latency gates are in the [private-beta report](backend/evaluation/private-beta-foundation-2026-10-09.md).

## Invite-only identity

Accounts are provisioned through a local administrative CLI; there is no registration, password-reset or session-claim HTTP endpoint. A stable UUID identifies each account. Usernames are case-folded, 3–100 characters from letters, digits and `. _ @ + -`; provisioning requires a unique password of 12–1,024 characters. No default/shared account or password is committed.

`argon2-cffi==25.1.0` supplies Argon2id hashing and verification, random salts and rehash detection. The application uses its `PasswordHasher` defaults rather than custom password cryptography. Unknown-account login performs comparable dummy-hash work and uses the same invalid-credentials error. Login verification is bounded to two active hash operations; cancellation retains the permit until the non-cancellable thread finishes. See the [Argon2 API](https://argon2-cffi.readthedocs.io/en/stable/api.html).

Successful login creates a random 32-byte opaque credential. The database stores its SHA-256 digest, client binding, user, expiry and revocation state; it does not store the cookie/bearer secret. Credentials expire absolutely after 12 hours by default, without refresh. Logout revokes the current credential; an administrator can revoke every credential, reset the password or disable the account. Reset/disable is serialized with login verification on current SQLite storage, preventing an old verified password from issuing a new credential after recovery.

## Browser and native transport

Web credentials are an HttpOnly, SameSite=Strict, Path=/ cookie, Secure by default. A separate CSRF value is delivered after sign-in or `/auth/me` and held only in memory. Cookie-authenticated mutations require an exact allowed Origin and matching `X-CSRF-Token`; credentialed CORS rejects wildcard origins. Cookies alone do not replace CSRF verification. The design follows the [OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [CSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).

Native login requests `client=native`; its bearer credential cannot be used as a web cookie, and a web credential cannot be used as a native bearer. The SwiftUI client stores the bearer in Keychain, scoped to the normalized endpoint and server user UUID, with `WhenUnlockedThisDeviceOnly` and synchronization disabled. UserDefaults can remember scoped non-secret references, never bearer tokens. Native restoration still validates `/auth/me`. See [Apple's Keychain documentation](https://developer.apple.com/documentation/security/using-the-keychain-to-manage-user-secrets) and the [native setup](ios/README.md).

Web account state and CSRF remain in memory; no bearer credential is placed in browser storage. An owned conversation selected or accepted in the UI sets an ID-only URL restoration hint; refresh resolves it through the authenticated API. New conversation, logout, expiry/account change and denied or missing hints clear it. Actual second-account UI checks verified that a first-account URL exposes no private content. Both clients clear private history, sources, calculations, draft/Studio state and active requests on sign-out/account change/credential expiry. Request-generation guards prevent a late response from populating the next account. Preview session hints are authorized through the same API; knowing an ID does not grant access. Native synthetic preview namespaces are isolated from personal preferences/credentials.

HTTPS with trusted certificate validation is required remotely. Development HTTP authentication requires `RORODJ_ENV=development`, explicit `RORODJ_AUTH_COOKIE_SECURE=false`, a loopback URL and an actual loopback ASGI peer. This exception cannot be used for a phone's LAN connection. Do not disable certificate validation or globally weaken ATS.

## Owned persistence and in-flight policy

Every chat, session list/read/delete, replay and audio request requires authentication. Newly created conversations derive their owner from the validated session; clients cannot submit an owner ID. Foreign, unowned and missing private GET/DELETE targets have the same safe 404. Authenticated rate accounting occurs before ownership lookup, so denied chat probes spend the user quota. Ownership authorization occurs before streamed HTTP 200 and before capacity is reserved. Missing new chat IDs create an owned conversation; a colliding existing foreign ID is rejected without revealing its contents.

The scoped repository rechecks credential expiry/revocation/disabled state and ownership inside the same version-checked acceptance transaction as profile, two messages, sources, tool evidence and accepted-turn replay storage. A credential invalidated before this boundary cannot save the generated result. Audio similarly rechecks identity before delivering a completed analysis. Logout cannot undo a commit that already completed; restore/replay the original accepted-turn UUID after a transport failure rather than creating another turn.

On SQLite, `BEGIN IMMEDIATE` serializes ownership/save checks with administrator mapping/recovery. Unscoped repository objects exist only for local administration and unit work; private HTTP dependencies always scope them. Migration `0005_private_beta_identity` preserves old text/evidence/versions/replay records and leaves legacy owner IDs null. No automatic first-login adoption or public claim endpoint exists.

## Conservative work limits

Defaults are configurable in `backend/app/config.py` and mirrored in `backend/.env.example`:

| Boundary | Default |
|---|---|
| Private requests | 20 per authenticated user per rolling minute; logout remains available |
| Login attempts | 6 per actual peer IP per minute; 2 active password hashes, no waiting queue |
| Chat/audio admission | 1 active globally and per user, queue depth zero |
| Expensive request deadline | 120 seconds across preparation, generation, validation/correction and saving |
| JSON/general body | 64 KiB before parsing; 15-second read deadline, including chunked bodies |
| Audio upload | 10 MiB file plus 64 KiB bounded multipart overhead |
| Audio decode | At most 60 seconds, 96 kHz input and 2 channels |
| Audio analysis | Resampled to at most 22.05 kHz for heavy analysis; original amplitude metrics retained |
| Audio worker deadline | 45 seconds, isolated process terminated/joined on cancellation or timeout |
| Conversation listing/context | Summaries paginated 1–50, offset at most 10,000; model context at most 20 recent messages |

Single-process counters are not fleet-wide quotas. Run one Uvicorn worker with the current single-model host. Increasing workers requires an external atomic admission/rate mechanism and a new capacity evaluation. The current full-history restore endpoint returns the owned conversation; it is not message-paginated. Large-history response bounds remain a later scaling gate.

Rate violations return 429; user-busy is 429, host/hash/limiter-capacity overload is 503, with `Retry-After`. Deadlines return 504 or typed stream errors; provider outages remain separate. There is no unlimited application queue. `/health` reports process/configuration identity. `/ready` uses a cached lightweight provider model inventory and independent admission capacity, never a generation probe. Advertised readiness does not guarantee a warm cache or a successful next generation.

The audio worker decodes through SoundFile with metadata/frame bounds. Unsupported codecs, including unsupported M4A, return a conversion request rather than using an unbounded fallback decoder. Work has bounded arrays/decode/time, not an asserted operating-system RSS cap. It is cancellable request-local analysis, not a durable audio/voice job service.

## Provisioning and recovery commands

Run from `backend` with the intended `RORODJ_DATABASE_URL`. Do not print `.env` or place passwords in command arguments/logs. The default commands prompt using `getpass`; `--password-stdin` is reserved for protected automation input.

```bash
.venv/bin/python scripts/private_beta_admin.py create-user your-account-name
.venv/bin/python scripts/private_beta_admin.py list-users
.venv/bin/python scripts/private_beta_admin.py reset-password USER_UUID
.venv/bin/python scripts/private_beta_admin.py revoke-all USER_UUID
.venv/bin/python scripts/private_beta_admin.py disable-user USER_UUID
```

Password reset revokes all existing credentials. Recovery requires trusted local administrator access; email verification, remote self-service recovery and MFA are not implemented. Protect the host account and database with the same care as the service.

The inspected live `backend/data` directory is 0700 and `rorodj.db` is 0600. The generic database engine does not automatically harden every custom storage path. Before a fresh default launch, use an owner-only directory and restrictive creation mask; review existing database/WAL/SHM permissions separately. Apply equivalent owner-only permissions to the actual `RORODJ_DATABASE_URL` path and protected configuration, not a guessed path:

```bash
umask 077
mkdir -p data
chmod 700 data
```

This mask affects files subsequently created in that shell; it does not repair existing files or prove disk encryption. Host/storage administration remains an operator responsibility.

To map legacy history, the administrator must choose the intended account and explicitly review a JSON file containing only the designated conversation IDs and their current expected versions:

```json
[{"session_id":"REVIEWED_LEGACY_ID","expected_version":0}]
```

```bash
.venv/bin/python scripts/private_beta_admin.py map-legacy USER_UUID reviewed-mapping.json --confirm-reviewed-mapping
```

Mapping is all-or-nothing and refuses missing, already-owned or version-changed conversations. It changes ownership only; it does not rewrite profiles/messages/evidence/versions. No legacy mapping was performed for this milestone. The owner decision belongs to the user/administrator, not the first successful login.

## Consistent backup and isolated restore

SQLite online backup captures committed WAL data. The CLI refuses to overwrite an existing destination and sets its immediate directory/file to 0700/0600. Choose a dedicated private backup directory: the command also tightens an already-existing immediate parent to 0700. Backups contain private messages, password hashes, credential digests, CSRF state and ownership; permissions are access control, not encryption. Keep them in administrator-only encrypted storage, never a public artifact or repository.

```bash
.venv/bin/python scripts/private_beta_admin.py backup /ABSOLUTE_PRIVATE_PATH/rorodj-dated.db
.venv/bin/python scripts/private_beta_admin.py restore-drill /ABSOLUTE_PRIVATE_PATH/rorodj-dated.db /ABSOLUTE_PRIVATE_PATH/new-isolated-restored.db
```

The drill requires a new isolated file, never the running database. It checks integrity, foreign keys and ordered all-column digests for every table, including users, credentials, ownership, profiles, messages, sources, evidence, versions and accepted turns. A successful backup alone is not a tested restore.

For real recovery: stop only the API, restore into a new private path and verify the drill; set `RORODJ_DATABASE_URL` to that path; run the compatible migrations and independently check user/owner/history counts before reopening the API. Revoke all restored users' credentials before serving because rollback can restore previously revoked sessions. Reconcile restored account-disable and password-reset state against the trusted administrator recovery record; reset passwords or disable accounts where that state is unknown or superseded. Token revocation alone does not prevent login with an older restored password hash. Keep the old database and backups for review; do not overwrite/delete them during recovery testing. Configuration/provider secrets remain separately protected outside the database backup.

Conversations/evidence/replay are retained until the owner explicitly deletes the conversation; deletion cascades those live rows. Upload temporary files are removed after worker termination/completion. No automatic history, account, expired-session or backup retention sweep is installed. Historical/evaluation backups are retained by this task. Before inviting external users, agree a retention/export policy and operational backup rotation/expiry; no new export route or erasure of already-created backups is claimed.

## Trusted HTTPS preparation and remaining acceptance

[Staging environment](deployment/private-beta/staging.env.example) and [Caddy example](deployment/private-beta/Caddyfile.example) are inactive templates using an invalid placeholder domain. They serve built web and authenticated API on one HTTPS origin, leave Uvicorn/model on loopback and trust forwarded headers only from the actual local proxy. Build web with an explicit reviewed `VITE_API_URL=https://APPROVED_ORIGIN`; set native's explicit HTTPS base URL to the same API. Never ship the localhost fallback as a remote endpoint.

Activation requires an approved reachable domain/network configuration, a trusted certificate and existing authorized infrastructure. Physical-iPhone acceptance additionally needs the device, Developer Mode and an available signing team/profile. No endpoint, certificate, membership purchase, public exposure, Apple account change or device success is invented. Sign-in/shared history/Stop/expiry/account switching and source/calculation restoration must be checked on the actual phone after those prerequisites exist.

The earlier unsigned native build compiled but actual login failed at Keychain storage and revoked its newly issued credential. Standard ad-hoc signed Simulator/Catalyst recovery builds pass. Actual signed Simulator login and same-namespace process relaunch restored Keychain authentication/owned sources without a password; different synthetic namespaces intentionally keep separate credentials/preferences. Actual second-account isolation and controlled synthetic expiry returned 401/cleared private UI; relaunch remained on sign-in without private content. Default expiry/password/ownership policy was unchanged. Native outage/reconnect was unverified at the 9 October handoff. On 10 October, actual Device Hub controls showed a controlled API connection error, then restored the same owned calculation and expanded evidence after API recovery: [control capture](backend/evaluation/private-beta-native-reconnect-ax-2026-10-10.txt), [runtime/readback](backend/evaluation/private-beta-resumed-runtime-2026-10-10.json). Screenshot capture was blank, so this adds no new native visual or VoiceOver approval. Catalyst Keychain runtime remains unverified.

Actual `accessibility-large` category/composer and ordinary keyboard safe area were observed. VoiceOver activation/dialog/focus was observed, but full reading order/critical-workflow, large-text source scrolling and authenticated landscape acceptance remain pending. Real Swift APIClient auth/replay remains separate transport proof; no Simulator result establishes physical-device proof. The dated report records only completed observations. Existing music-domain semantic review, V5 promotion and release eligibility are unchanged.

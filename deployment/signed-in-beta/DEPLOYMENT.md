# Deployment preparation — operator input still required

Do not run these production steps during local preparation. No production host,
database, storage, Redis, payment or email delivery has been contacted by this
workflow. Obtain explicit deployment authorization later.

## 1. Inventory and preserve the actual installation

Identify the actual server architecture, existing Compose project/configuration,
image digests, database/schema/migration history, media volumes or private object
bucket, Redis/legacy queue state, worker configuration and reverse proxy/TLS
state. Repository sample project/volume names are not evidence of the live names.
Preserve `AUTH_SECRET`, password hashes and all existing production credentials.
Merge reviewed optional Copilot fields into the existing environment; do not
replace it with an example. Follow [DATA-PRESERVATION.md](DATA-PRESERVATION.md).

## 2. Build and verify off-server

The current website baseline is 1 vCPU / 2 GB RAM / 70 GB total disk. Free disk,
load, connections and media growth are unknown. Do not build or run inference
alongside live website traffic on it. Verify the target CPU architecture first.

On the authorized build machine, using the exported release:

```sh
: "${RORO_RELEASE_ID:?set this release ID}"
: "${RORO_TARGET_PLATFORM:?verify intended Linux architecture first}"
docker build --platform "$RORO_TARGET_PLATFORM" --file website/Dockerfile --tag "roro-website:$RORO_RELEASE_ID" website
docker build --platform "$RORO_TARGET_PLATFORM" --file copilot-api/Dockerfile --tag "rorodj-api:$RORO_RELEASE_ID" copilot-api
```

These commands build only; they do not push or deploy. Record exact image IDs or
digests, not whichever image is newest. Application and worker must use the same
website image. FFmpeg/FFprobe, worker TypeScript/tsx dependencies, runtime blog
content, fonts and generated Prisma are part of the Docker runtime. The build
uses the saved font snapshot and the embedded client's own lockfile, without a
running preview or standalone login client. Prisma and Next output are generated
inside the target image; Mac `.next`, `node_modules` and virtual environments do
not ship. Record any platform-specific dependency resolution in the target-image
acceptance receipt. API constraints pin the tested dependency closure; no optional
voice or MLX packages are installed in that API image.

Validate the exported release/image against fresh isolated synthetic services:
app plus matching worker, Postgres/Redis, local storage, simulated payments and
file email. Verify actual workflows, including saved bytes/history/owner checks,
rather than treating HTTP 200 or an image build as functional proof. Production
payment/email services must not be used to complete this local verification.

## 3. Preserve the existing HTTPS route

Merge `deployment/website-streaming.Caddyfile.fragment` before the existing
compressed catch-all handler. Keep the existing hostname, certificates, Caddy
state, DNS, website signing secret and unrelated routes. Do not use a TLS-skip
flag. Test the intended public-domain certificate/redirect/cookie behavior later
on the actual host; parsing a configuration or local HTTPS is not that proof.

Browser Copilot traffic stays same-origin under `/api/dj-bot/`. Only the website
server talks to the private API. Publish no database, Redis, API plaintext,
inference or control port to the Internet. Configure exact website origins and
real private service peer networks; do not trust arbitrary forwarded headers.
The API example disables Uvicorn proxy-header trust. Its observed ingress peer
is the private API proxy; verify that actual address/subnet rather than assuming
the browser's IP reaches it. The website Caddy fragment overwrites the trusted
client-IP header at the network edge.

## 4. Apply reviewed pending migrations only

After fresh backups and a verified isolated restore, compare the shipped Prisma
and API Alembic histories with the actual database. Review every pending change.
Run `prisma migrate deploy` only against the inventoried production authority in
the authorized window. Do not use `migrate dev`, reset, demo seed or database
replacement. The API startup applies additive Alembic migrations; review and
rehearse those before starting new API code. Unknown/newer migrations stop the
release until reviewed. Keep existing IDs and owner mappings; never merge users
by handle or email.

## 5. Switch application and worker code together

`deployment/website.override.example.yml` is an inactive merge example. Review
the merged configuration against the existing live Compose file and exact media
mounts. Select the verified immutable image for both app and worker, use
`--no-build --pull never --no-deps app worker`, and preserve existing DB/Redis/
media/proxy services and volumes. Do not use the historical `deploy.sh`, choose
the newest image automatically, or run `compose down -v`.

Keep Copilot disabled until the separate API/inference path and the short
intended-host acceptance check pass. Then explicitly configure:

- Website: `RORO_DJ_COPILOT_ENABLED=true`, `RORO_DJ_BETA_MODE=false`, exact HTTPS
  website origins, private API origin and the matching server-only bridge key.
- API: `RORODJ_COPILOT_ENABLED=true`, `RORODJ_COPILOT_PUBLIC_SIGNED_IN=true`,
  `RORODJ_BETA_WEBSITE_AUTH_REQUIRED=false`, durable admission, secure cookies,
  matching bridge key, verified website authority and private native control key.
- Existing global `DJ_COPILOT` feature flag must not disable access. Use the
  existing ADMIN control/audit flow, not per-account grants or forced flag tricks.

Leave live microphone recording/transcription and optional bounded continuation
off in this beta profile. The current model, revision, temperature, reply limit,
prefill/cache settings and generation concurrency remain unchanged.

## 6. Verify and roll application code back safely if necessary

Check existing/new login/logout, session expiry, foreign-account denial, ordinary
New, accepted history/citations after refresh, active Stop, ordered steering,
quota/busy drafts, provider recovery and emergency disable on the intended host.
Check uploads/media/worker jobs if enabled. Keep inference private and available
for the published testing window; a sleeping/offline Mac cannot serve it.

For a code rollback, disable Copilot, drain/acknowledge active work and select
the previously verified compatible image for BOTH app and worker. Use the same
existing environment/database/media mounts. Roll code back only after confirming
that its reader/worker supports the current schema. Do not run down migrations
or restore an old database over newer accounts, orders, uploads or conversations.
If schema compatibility is unknown, leave the affected feature disabled and
reconcile safely; do not claim that a health check proves rollback success.

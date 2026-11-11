# Deploying RORO music

Three supported targets. **Read this section before choosing**, because they are
not equivalent.

| | Netlify | Railway (Docker) | DigitalOcean droplet |
| --- | --- | --- | --- |
| Browsing, auth, cart, checkout, licences, messaging, projects, admin | works | works | works |
| Playing existing tracks | works | works | works |
| **Uploading a new track** | **fails** | works | works |
| Animated cover upload | fails | works | works |
| Database | bring your own (Neon, Supabase) | provisioned in-project | in the stack |
| Redis | bring your own | provisioned in-project | in the stack |
| Background worker (email delivery) | **no** | manual | in the stack |
| You operate the host | no | no | **yes** |

Section C is the current production target: a single droplet running the whole
stack behind Caddy. It is the only one of the three that runs the job worker,
which matters more than it sounds — see "The worker is not optional" below.

The difference is ffmpeg. The audio pipeline shells out to `ffmpeg` and
`ffprobe` for preview generation, waveform extraction and animated covers
(`src/lib/audio/ffmpeg.ts`, `src/lib/motion.ts`). Netlify runs Next.js on
serverless functions, which have no ffmpeg binary and cannot be given one, so
uploads fail at the processing step — with everything already seeded playing
perfectly, which makes it an easy fault to miss until a producer tries to sell
something.

If uploads matter, deploy the Docker image (below). If the site is a shopfront
for a catalogue that is loaded another way, Netlify is simpler and cheaper.

---

## A. Netlify

`netlify.toml` is committed and carries the build command, the Next.js plugin
and the build-time environment. Nothing in it is secret — the two placeholder
values there exist only so `prisma generate` and `next build` can run, and
neither reaches the running site.

### Prerequisites, in order

1. **A PostgreSQL database.** Netlify does not provide one. Neon and Supabase
   both have a free tier and both give a connection string. Use the *pooled*
   connection string: serverless functions open a connection per invocation and
   will exhaust a direct connection limit quickly.
2. **Object storage.** `STORAGE_DRIVER` must be `s3`; the local driver writes to
   a function's disk, which is ephemeral and per-invocation. Cloudflare R2 or
   any S3-compatible bucket. Keep it **private** — media is served through the
   app's signed-URL routes, which enforce per-object authorisation.
3. Redis is optional and can be left unset.

### Deploy

```
netlify login          # opens a browser
netlify init           # link or create the site
netlify env:set DATABASE_URL "postgres://…"      # pooled URL
netlify env:set AUTH_SECRET "$(openssl rand -base64 48)"
netlify env:set PAYMENT_WEBHOOK_SECRET "$(openssl rand -base64 32)"
netlify env:set APP_URL "https://<your-site>.netlify.app"
netlify env:set APP_ENV demo
netlify env:set STORAGE_DRIVER s3
netlify env:set STORAGE_BUCKET roro-media
netlify env:set S3_ENDPOINT "https://<account>.r2.cloudflarestorage.com"
netlify env:set S3_REGION auto
netlify env:set S3_ACCESS_KEY_ID "…"
netlify env:set S3_SECRET_ACCESS_KEY "…"
netlify env:set S3_FORCE_PATH_STYLE true
netlify deploy --build --prod
```

### Migrations

Netlify has no release phase, so `prisma migrate deploy` does not run for you.
Run it against the production database from your own machine, before the first
deploy and after any schema change:

```
DATABASE_URL="postgres://…" npx prisma migrate deploy
DATABASE_URL="postgres://…" npm run db:seed     # optional demo data
```

Use the **direct** (non-pooled) URL for migrations. Poolers reject the advisory
locks Prisma takes to serialise them.

---

## B. Railway (Docker)

Target: Railway (app + Postgres + Redis), Cloudflare R2 (media storage).

The image is a three-stage Dockerfile. The runtime layer carries no toolchain and
no source — only the built output, production dependencies, and **ffmpeg**, which
is a hard requirement rather than an optimisation: the audio pipeline shells out
to it for preview generation and waveform extraction. An image without ffmpeg
boots cleanly and then fails every single upload, which is the worst possible way
to discover the omission.

## 1. Provision

In the Railway project, add:

- **PostgreSQL** — exposes `DATABASE_URL`
- **Redis** — exposes `REDIS_URL`
- **The app service** — deployed from this repository, builder `DOCKERFILE`
  (already declared in `railway.json`)

## 2. Environment variables

Set these on the **app service**. Values in `${{...}}` are Railway references,
which keep working if a database is recreated; typing the literal URL does not.

| Variable | Value | Notes |
| --- | --- | --- |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | |
| `REDIS_URL` | `${{Redis.REDIS_URL}}` | |
| `NODE_ENV` | `production` | |
| `APP_ENV` | `demo` | See "Demo mode" below — read it before setting this |
| `APP_URL` | `https://<your-domain>` | No trailing slash; used to build links in outbound email |
| `AUTH_SECRET` | 32+ random chars | `openssl rand -base64 48` |
| `PAYMENT_WEBHOOK_SECRET` | 16+ random chars | `openssl rand -base64 32` |
| `STORAGE_DRIVER` | `s3` | |
| `STORAGE_BUCKET` | `roro-media` | Must match the R2 bucket you create |
| `S3_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` | |
| `S3_REGION` | `auto` | R2 ignores region, but the SDK requires one |
| `S3_ACCESS_KEY_ID` | from R2 | |
| `S3_SECRET_ACCESS_KEY` | from R2 | |
| `S3_FORCE_PATH_STYLE` | `true` | |

Set them in Railway's UI or `railway variables`. **Never commit them** — `.env*`
is gitignored and no env file is tracked.

`AUTH_SECRET` is deliberately *not* baked into the image. The build stage sets a
throwaway value because Next constructs the validated env while collecting page
data, but build and runtime are separate stages, so nothing from it reaches the
shipped image. If the real secret is missing at runtime the server refuses to
boot — a placeholder that silently became the production session-signing key
would be far worse than a failed start.

## 3. Storage

Create an R2 bucket named to match `STORAGE_BUCKET`. Cloudflare only answers TLS
on `<account-id>.r2.cloudflarestorage.com` once R2 is enabled on the account; if
that hostname refuses the TLS handshake, R2 is not enabled yet or the account ID
is wrong. The endpoint is shown in the Cloudflare dashboard under R2 → the bucket
→ Settings, so copy it from there rather than assembling it by hand.

Keep the bucket **private**. Media is served through the app's signed-URL routes,
which enforce per-object authorisation; a public bucket bypasses that entirely and
would expose unreleased tracks and message attachments to anyone with a URL.

## 4. Deploy

`railway.json` runs migrations before the server starts:

```
npx prisma migrate deploy && npm run start
```

Health check is `GET /api/health`, which performs an actual `SELECT 1` round-trip
and returns 503 when the database is unreachable — so Railway will not route
traffic to an instance that cannot serve it.

## 5. Seed (optional, demo data)

The seed is deterministic and idempotent, so re-running it is safe:

```
railway run npm run db:seed
```

Demo account passwords come from `SEED_DEMO_PASSWORD`. If you seed a
publicly-reachable deployment, set that to something you choose — the default in
`.env.example` is public knowledge.

## Demo mode

`APP_ENV=demo` is an explicit opt-out that permits `PAYMENT_PROVIDER=simulated`
and `EMAIL_DRIVER=console` in production. Without it the server refuses to start
under either, which is intended: a live site silently discarding password-reset
mail, or taking payments that never settle, is a much more damaging failure than
a refusal to boot.

It does **not** relax `PAYMENT_WEBHOOK_SECRET`. The simulated provider still signs
its callbacks, so an unauthenticated webhook endpoint is a hole in demo mode too.

Turning demo mode off requires real credentials for a payment provider and an SMTP
sender. **No real payments are processed in demo mode** — do not point real
customers at it.

## Local verification before pushing

The image was verified locally against the compose stack:

```
docker build -t roro:test .
docker run -d --name roro-imagetest --network roro_default -p 3999:3000 \
  -e NODE_ENV=production -e APP_ENV=demo -e APP_URL=http://localhost:3999 \
  -e AUTH_SECRET=... -e PAYMENT_WEBHOOK_SECRET=... \
  -e DATABASE_URL=postgresql://roro:roro_dev_password@roro-postgres:5432/roro \
  -e REDIS_URL=redis://roro-redis:6379 \
  -e STORAGE_DRIVER=s3 -e STORAGE_BUCKET=roro-media \
  -e S3_ENDPOINT=http://roro-minio:9000 -e S3_REGION=us-east-1 \
  -e S3_ACCESS_KEY_ID=roro_minio_admin -e S3_SECRET_ACCESS_KEY=roro_minio_password \
  roro:test
curl localhost:3999/api/health
```

Doing this first is worth the few minutes: a broken Dockerfile found locally costs
nothing, while the same fault found mid-deploy costs a rollback.

## Note on the lockfile

The image installs with `npm install`, not `npm ci`. sharp ships prebuilt native
binaries as platform-specific optional dependencies, and a lockfile generated on
macOS cannot record the linux-x64 set this image needs — `npm ci` then rejects the
install as out of sync. The lockfile is still copied in and still pins every
resolvable version; npm only adds the platform binaries it could not have known
about. If the project ever builds its lockfile on Linux, switch back to `npm ci`.

---

# C. DigitalOcean droplet (Docker Compose + Caddy)

The current production target.

```
internet
  │
  ▼  :80 / :443            ← the only ports published to the host
caddy ──────────────────────────────────────────┐
  │  http://app:3000                            │  automatic HTTPS,
  ▼                                             │  www → apex redirect
app (Next.js + ffmpeg)      worker (jobs)       │
  │            │              │                 │
  ├────────────┴──────────────┤                 │
  ▼                           ▼                 │
postgres :5432            redis :6379           │  private compose network,
(pgdata volume)           (redisdata)           │  no host ports
  │                                             │
  └── media volume (STORAGE_DRIVER=local) ──────┘
```

Everything below is run from `~/roro` on the droplet unless it says otherwise.

## 0. Two things to know before starting

**The worker is not optional.** `email.deliver` and `notification.fanout` are
handled only by the worker process (`src/lib/queue/worker.ts`). Without it,
account verification and password-reset mail is written to the queue and never
sent, while the site otherwise looks perfectly healthy. `docker-compose.prod.yml`
runs it as its own service for that reason.

**Do not build on the droplet if you can avoid it.** `next build` peaked at
**1.80 GB** of RSS when measured on this repository. The droplet has 2 GB total,
shared with Postgres, Redis, Caddy and the OS, so a build on the host will
usually be OOM-killed — and when it is not, it takes a long time on one vCPU.
Build on your Mac and push an image (§4a). Building on the droplet with swap
(§4b) is the fallback, not the default.

## 1. Server preparation

Nothing here changes the firewall or SSH. Inspect first:

```
ssh root@64.226.74.113
docker --version && docker compose version
ufw status verbose          # expect 22, 80, 443 to be allowed
free -h && df -h /
```

If 80/443 are not open, review the rule before applying it, and never touch the
SSH rule while connected over SSH:

```
ufw allow 80/tcp
ufw allow 443/tcp
ufw status numbered
```

Do **not** open 3000, 5432 or 6379. Nothing needs them from outside, and the
compose stack does not publish them.

## 2. Get the code onto the droplet

The repository is private, so the droplet needs read-only access of its own.
Use a **deploy key** — a key pair that grants access to this one repository and
nothing else in the account.

On the droplet:

```
ssh-keygen -t ed25519 -C "roro-droplet-deploy" -f ~/.ssh/roro_deploy -N ""
cat ~/.ssh/roro_deploy.pub
```

Copy that public key into GitHub → the roro repository → Settings → Deploy keys
→ Add deploy key. **Leave "Allow write access" unchecked** — the server only
ever pulls. Then:

```
cat >> ~/.ssh/config <<'EOF'
Host github.com
  IdentityFile ~/.ssh/roro_deploy
  IdentitiesOnly yes
EOF
chmod 600 ~/.ssh/config

ssh -T git@github.com          # expect: "successfully authenticated"
git clone git@github.com:<you>/roro.git ~/roro
cd ~/roro
```

A deploy key is preferred over a personal access token because it cannot reach
your other repositories, it is not a password, and revoking it affects only this
server. Never put your GitHub password on the droplet.

## 3. Configure

```
cd ~/roro
cp .env.production.example .env
chmod 600 .env
```

Generate the secrets on the droplet and paste them in — do not reuse values from
your laptop's `.env`, and do not send them through chat:

```
openssl rand -base64 48      # AUTH_SECRET
openssl rand -hex 24         # POSTGRES_PASSWORD  (hex: no URL-encoding traps)
openssl rand -base64 32      # PAYMENT_WEBHOOK_SECRET
```

For the first deployment leave `RORO_CADDYFILE=./deploy/Caddyfile.ip`,
`APP_ENV=demo`, `PAYMENT_PROVIDER=simulated`, `STORAGE_DRIVER=local`, and set
`APP_URL=http://64.226.74.113`.

`.env` must never be committed. `.gitignore` covers it; `chmod 600` keeps it
from other accounts on the host.

## 4a. Build on your Mac, run on the droplet (recommended)

Both machines are x86-64, so no cross-building is needed. Using GitHub Container
Registry, from the repository on your Mac:

```
docker build -t ghcr.io/<you>/roro:$(date -u +%Y%m%d-%H%M) -t ghcr.io/<you>/roro:latest .
echo "$GITHUB_TOKEN" | docker login ghcr.io -u <you> --password-stdin
docker push ghcr.io/<you>/roro --all-tags
```

Use a token with `write:packages` only, and pipe it from a variable or a file so
it does not land in shell history. On the droplet, authenticate with a token
that has `read:packages` only, set `RORO_IMAGE` in `.env` to the **immutable
dated tag** — not `latest`, so a rollback has something specific to go back to —
then pull:

```
docker compose -f docker-compose.prod.yml pull
```

## 4b. Build on the droplet (fallback)

Only if a registry is not an option. Add swap first, or the build will be killed:

```
free -h                                   # confirm there is no swap already
fallocate -l 4G /swapfile
chmod 600 /swapfile
mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab     # survives reboot
free -h
```

This writes to `/etc/fstab` and permanently changes the droplet's memory
configuration — a deliberate change, not a side effect. Swap on the droplet's
disk is slow; expect the build to take several minutes and the site to be
sluggish while it runs. Then:

```
docker compose -f docker-compose.prod.yml build
```

## 5. Start, migrate, verify

Bring up the data services first, run migrations against them, then start the
application. Migrations are a separate, explicit step — never wired into
container start-up, so a deploy can never quietly alter the schema:

```
docker compose -f docker-compose.prod.yml up -d postgres redis
docker compose -f docker-compose.prod.yml ps

docker compose -f docker-compose.prod.yml run --rm app npx prisma migrate deploy

docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml ps
```

`prisma migrate deploy` applies pending migrations and never resets or drops.
**Never run `prisma migrate dev`, `migrate reset` or `npm run db:reset` against
production** — they are destructive by design and exist for local work.

Do **not** run `npm run db:seed` on production. The seed creates fictional
producers, tracks and transactions; on a live marketplace that is both confusing
and, under §5 UWG, a legal problem in the German market RORO targets.

Verify:

```
curl -fsS http://64.226.74.113/api/health          # {"status":"ok"}
docker compose -f docker-compose.prod.yml ps       # all Up, app healthy
docker compose -f docker-compose.prod.yml logs --tail=50 app
docker compose -f docker-compose.prod.yml logs --tail=20 worker   # "[worker] starting"
docker stats --no-stream
```

### What the IP test can and cannot prove

`/api/health` performs a real `SELECT 1`, so a green response proves the app is
up, the database is reachable and migrations ran. Pages render and static assets
serve.

**Logging in will not work over `http://<ip>`, and that is correct behaviour.**
Session cookies carry the `Secure` attribute whenever `NODE_ENV=production`
(`src/lib/auth.ts`), and browsers discard `Secure` cookies received over plain
HTTP. Signup, login, checkout and messaging are therefore untestable until HTTPS
is live. The fix is a certificate, not a weakened cookie — do not "temporarily"
disable `Secure` to make this step pass. Those flows are covered in Checkpoint 5,
after the domain is live.

## 6. Domain and HTTPS

Only after §5 is green. Confirm the exact domain first, then in GoDaddy → My
Products → Domains → the RORO domain → DNS → Manage DNS:

| Type | Name | Value | TTL |
| --- | --- | --- | --- |
| A | `@` | `64.226.74.113` | 600 |
| CNAME | `www` | `@` | 600 |

**Look at the existing records before changing anything.** Edit the existing `@`
A record rather than adding a second one — two A records on `@` round-robin
traffic to a host that is not yours. GoDaddy parking pages usually leave an
`A @ → parking-ip` and a `CNAME www → parking`; those are the two to change.

**Do not delete `MX`, `TXT`, `SPF`, `DKIM`, `DMARC` or domain-verification
records.** They carry email and service verification, they have nothing to do
with where the website points, and removing them silently breaks mail delivery
for the domain.

Wait for propagation, then confirm from your Mac — not from a browser, which
caches aggressively:

```
dig +short example.com
dig +short www.example.com
```

Both must show `64.226.74.113` before continuing. Only then switch Caddy over,
because a certificate request for a domain that does not yet resolve here fails
and counts against a Let's Encrypt rate limit:

```
# in .env on the droplet
RORO_CADDYFILE=./deploy/Caddyfile
RORO_DOMAIN=example.com
RORO_TLS_EMAIL=you@example.com
APP_URL=https://example.com

docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml logs -f caddy      # watch the issuance
```

`APP_URL` must be updated in the same pass: it is what outbound email links and
absolute URLs are built from, and leaving it as the IP produces mail pointing at
a URL that no longer serves the site. The app must be restarted for it to take
effect, which `up -d` does.

Verify all four entry points:

```
curl -sSI http://example.com      | head -1     # 308 → https
curl -sSI http://www.example.com  | head -1     # 308 → https
curl -sSI https://www.example.com | head -1     # 301 → apex
curl -sS  https://example.com/api/health        # {"status":"ok"}
```

Once HTTPS has been stable for a few days, enable HSTS by uncommenting the
`Strict-Transport-Security` line in `deploy/Caddyfile`. Not before: it is a
promise browsers cache and will not let you retract early.

## 7. Day-to-day operations

```
# Logs
docker compose -f docker-compose.prod.yml logs -f app
docker compose -f docker-compose.prod.yml logs -f worker
docker compose -f docker-compose.prod.yml logs --tail=100 caddy

# Status and resources
docker compose -f docker-compose.prod.yml ps
docker stats --no-stream
free -h && df -h / && docker system df

# Restart one service / everything
docker compose -f docker-compose.prod.yml restart app
docker compose -f docker-compose.prod.yml up -d

# Stop (containers only — volumes and data are untouched)
docker compose -f docker-compose.prod.yml stop
```

`docker compose down -v` deletes the volumes, and with them the database and
every upload. There is effectively no reason to run it on this host.

Disk fills quietly on a 70 GB box. Container logs are capped at 10 MB × 3 files
per service in the compose file; the rest is images and build cache:

```
docker system df                    # look before deleting
docker image prune                  # dangling images only — safe
docker builder prune                # build cache — safe, slows the next build
```

Avoid `docker system prune -a`: it removes every image not currently in use,
including the previous release you would roll back to.

## 8. Updating

```
# On your Mac: verify, then build and push a new dated tag
npm run verify
docker build -t ghcr.io/<you>/roro:$(date -u +%Y%m%d-%H%M) .
docker push ghcr.io/<you>/roro:<that-tag>
git push

# On the droplet
cd ~/roro
./scripts/ops/backup-db.sh                                    # before any migration
git pull
# set RORO_IMAGE to the new tag in .env
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml run --rm app npx prisma migrate deploy
docker compose -f docker-compose.prod.yml up -d
curl -fsS https://example.com/api/health
```

Back up before migrating, every time. A migration is the one routine operation
that can destroy data, and the dump is the only thing that makes it reversible.

## 9. Rolling back

Code rollback is quick, because images are tagged by date:

```
# in .env, set RORO_IMAGE to the previous tag
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
curl -fsS https://example.com/api/health
```

**A schema migration does not roll back with the image.** Prisma has no
automatic down-migration. If the bad release also migrated the database, the
options are: roll the app back and leave the schema ahead (works only if the
change was additive — a new nullable column, a new table), or restore the
pre-deploy dump with `./scripts/ops/restore-db.sh`, which loses everything
written since. This is why §8 takes a backup first, and why additive migrations
are worth the extra deploy.

Never make a rollback depend on deleting production data.

## 10. Moving media to object storage

`STORAGE_DRIVER=local` keeps uploads in the `media` volume on the droplet. That
is fine for a first deployment and wrong for a music platform at any real
volume: 70 GB fills fast with WAVs and stems, the volume is not covered by the
database backup, and the disk is a single point of failure.

The application already speaks S3 through `src/lib/storage/` — moving is a
configuration change, not a code change:

```
STORAGE_DRIVER=s3
STORAGE_BUCKET=roro-media
S3_ENDPOINT=https://fra1.digitaloceanspaces.com     # or an R2 endpoint
S3_REGION=fra1
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
S3_FORCE_PATH_STYLE=false
```

DigitalOcean Spaces in FRA1 sits next to the droplet and keeps media in the EU,
which matters for GDPR. Cloudflare R2 has no egress fees. Both are paid; neither
is provisioned by this repository.

**Keep the bucket private.** Media is served through the app's signed-URL routes
which enforce per-object authorisation; a public bucket bypasses that entirely
and exposes unreleased masters, stems and message attachments to anyone holding
a URL.

Existing files do not migrate themselves — copy the `media` volume into the
bucket before switching, or previously uploaded audio 404s.

## 11. A deployment user instead of root

Everything above runs as root, which is how the droplet is set up today. Moving
to a dedicated user is worth doing, carefully, **without closing the root door
until the new one is proven**:

```
adduser --disabled-password --gecos "" deploy
usermod -aG docker deploy                 # docker group ≈ root; grant deliberately
rsync -a --chown=deploy:deploy ~/.ssh/authorized_keys /home/deploy/.ssh/
chmod 700 /home/deploy/.ssh && chmod 600 /home/deploy/.ssh/authorized_keys
```

Then, **from a second terminal on your Mac while the root session stays open**:

```
ssh deploy@64.226.74.113
docker ps
```

Only once that works, move `~/roro` to the new user and consider hardening SSH
(`PermitRootLogin no`, `PasswordAuthentication no` in
`/etc/ssh/sshd_config.d/`). Keep the working session open while you
`systemctl reload ssh` and test in a third terminal — an sshd config error with
no open session is a locked door, and recovery means the DigitalOcean web
console.

## 12. Monitoring

No Prometheus, no Grafana — on 2 GB the monitoring stack would be the largest
thing on the host.

- DigitalOcean's built-in droplet graphs (CPU, memory, disk, bandwidth) are free
  and enabled by default. Set an alert policy for memory > 85% and disk > 80%.
- `/api/health` is a suitable target for any external uptime checker; it returns
  503 when the database is unreachable, so it detects more than "the process is
  running". Use a service that alerts you, since nothing on this host will.
- On the box: `docker compose ps`, `docker stats --no-stream`, `free -h`,
  `df -h /`, `docker system df`.

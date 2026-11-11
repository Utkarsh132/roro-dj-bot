# Isolated verification of this package

Nothing here deploys or contacts DigitalOcean. All actions are explicit. The
website source is built from `website/`; its production image is launched with
fresh, labelled PostgreSQL/media/mail/Redis volumes on one **internal** Docker
network. Published ports bind only to `127.0.0.1`: website3017, PostgreSQL55437,
Redis56387. Do not change those targets or import production environment files.

The default website disables Copilot. Payments are simulated, email is written
to a fresh local file volume, and storage stays in fresh local media. The
optional simulated Copilot profile uses the packaged fallback/deterministic
tools and an isolated API database; it starts no inference model. Its512MiB/
0.5CPU allowance is **outside** the website's resource budget.

## Build and prepare locally

Read the parent deployment/status documents first. Verify architecture before
building a future server image. These are local commands, not permission to push
images or access production. Builds require more memory than the1vCPU/2GiB target.

```sh
cd "/absolute/path/to/upload-ready"
python3 -m unittest discover -s verification -p 'test_*.py' -v
node --check verification/fixture.mjs
node --check verification/migration-rehearsal.mjs
node --check verification/snapshot-hashes.mjs
docker build --file website/Dockerfile --tag roro-website:release-check-20261016 website
# Optional simulated API image; it contains no model or real credentials:
docker build --file copilot-api/Dockerfile --tag roro-api:release-check-20261016 copilot-api
```

`postgres:16-alpine` and `redis:7-alpine` must already be available locally. The
harness refuses implicit pulls, remote Docker contexts, production endpoints,
provider credentials, external volumes and unlabelled resources in its project.
If an image is missing, obtain/review the required official image separately
before starting validation; no registry upload is part of this task.

Set a **new** private run directory outside the package; the helper creates it
with private permissions and generates fresh secrets there. Never copy that
directory or fixture credentials into the release/archive. Replace the path
below with a new directory under your home `.codex/local-evaluations/`.

```sh
RUN_DIR="$HOME/.codex/local-evaluations/release-check-20261016-private"
python3 verification/local_release.py prepare --run-dir "$RUN_DIR" --image roro-website:release-check-20261016 --api-image roro-api:release-check-20261016
python3 verification/local_release.py verify-config --run-dir "$RUN_DIR"
python3 verification/local_release.py up-services --run-dir "$RUN_DIR"
```

## Rehearse historical migrations before current workflows

Use a fresh empty synthetic database for the baseline phase. This applies only
the package's migrations before October2026 and creates exactly two synthetic
accounts, a private one-second WAV and a clearly simulated paid financial row.
Then apply the full packaged migration history and verify every original field,
password hash and stored master byte before login/processing modifies anything.
No production snapshot is needed for this synthetic phase.

```sh
python3 verification/local_release.py migrate-baseline --run-dir "$RUN_DIR"
python3 verification/local_release.py migrate --run-dir "$RUN_DIR"
python3 verification/local_release.py up --run-dir "$RUN_DIR"
python3 verification/local_release.py fixture --phase migration-readback --run-dir "$RUN_DIR"
python3 verification/local_release.py fixture --phase seed --run-dir "$RUN_DIR"
python3 verification/local_release.py fixture --phase check --run-dir "$RUN_DIR"
python3 verification/local_release.py fixture --phase copilot-off --run-dir "$RUN_DIR"
```

For a simple fresh-schema run, omit `migrate-baseline`, run full `migrate`, then
`up`, `seed` and `check`. Do not run a general demo seed or reset command.

`check` is one-shot. It verifies rendered HTML; two actual website logins; exact
private audio bytes, Range and download; decoder metadata; foreign/guest denial;
multipart and resumable upload readback/idempotency; an actual durable worker's
stored derivative/waveform; and actual simulated checkout/signed-webhook replay
with order/payment/licence database readback. It uses a one-second synthetic
tone and bounded polling, not a stress test. A successful decoder/HTTP probe is
**not** proof of browser audio playback; verify playback and seeking in the
local browser separately and capture evidence. The actual fixture password and
cookies remain in the fresh private mail volume, never in the public receipt.

## Optional Copilot negative and successful simulated controls

The negative profile enables the website gate with an unavailable loopback
upstream and verifies closed access. The successful profile starts only the
packaged fallback API in the app's network namespace, with a shared fresh bridge
key. It verifies the exact-owner beta grant, a computed-theory NDJSON answer,
accepted-history restoration and another approved user's ownership denial;
the temporary foreign grant is then withdrawn. Existing website sessions are
used throughout; no separate password system is introduced.

```sh
python3 verification/local_release.py up --copilot-failclosed --run-dir "$RUN_DIR"
python3 verification/local_release.py fixture --phase copilot-failclosed --copilot-failclosed --run-dir "$RUN_DIR"
python3 verification/local_release.py up --copilot-simulated --run-dir "$RUN_DIR"
python3 verification/local_release.py fixture --phase copilot-on --copilot-simulated --run-dir "$RUN_DIR"
python3 verification/local_release.py fixture --phase readback --copilot-simulated --run-dir "$RUN_DIR"
python3 verification/local_release.py fixture --phase logout --copilot-simulated --run-dir "$RUN_DIR"
```

Wait for the optional API's private health before its fixture if its first boot
migrations are still running. No model latency or public AI readiness follows
from this simulated success. Provider streaming/steering/Stop race tests and the
separate unchanged real-model browser proof belong in the release evidence.

## Protected historical local-snapshot rehearsal

`snapshot_rehearsal.py` optionally restores an explicitly supplied protected
**local historical** `.dump` into a second database named
`roro_release_rehearsal_20261016` in this owned PostgreSQL container. The website
and worker never point at it. No snapshot, credentials or original-row content
is exported. Original columns/rows are compared using per-row hashes before and
after migrations, including User IDs/password hashes and financial ownership.
This is separate from synthetic workflow validation and does not prove today's
live state or stored media bytes. The dump must be outside this release with
private permissions. The target must not already exist.

```sh
python3 verification/snapshot_rehearsal.py restore --run-dir "$RUN_DIR" --snapshot "/protected/local/historical/website-before.dump"
python3 verification/snapshot_rehearsal.py migrate --run-dir "$RUN_DIR"
python3 verification/snapshot_rehearsal.py readback --run-dir "$RUN_DIR"
```

Fresh **future production** backup/restore verification remains pending and
requires separately authorized live access. Never use the historical dump as a
replacement for the authoritative live database.

## Scope, resource measurements and cleanup

The four website services have aggregate CPU quotas1.0 and memory caps1440MiB
(app640, worker320, PostgreSQL384, Redis96), leaving608MiB of a nominal2GiB for
the host/proxy/overhead. They share the Docker VM and Mac, not an isolated real
1CPU server. Record `docker stats`, throttling/OOM/queue age, actual resource
limits and bounded request latency during acceptance; quotas alone prove no
capacity. Total disk70GB does not establish free space or upload headroom.

The local Chromium browser may accept Secure cookies on the localhost
exception. Cookies remain Secure/HttpOnly; do not weaken runtime auth for a
preview. Physical iPhone Safari/Android and HTTPS/proxy testing remain separate
gates. Recheck ports, interrupted requests, refresh/history and mobile viewport
layout in the local browser; label viewport checks separately from real devices.

```sh
python3 verification/local_release.py status --run-dir "$RUN_DIR" --copilot-simulated
python3 verification/local_release.py stop --run-dir "$RUN_DIR" --copilot-simulated
# Explicitly removes ONLY this run's labelled disposable containers/volumes:
python3 verification/local_release.py cleanup --delete-disposable-data --run-dir "$RUN_DIR" --copilot-simulated
```

Private receipts remain outside the package. The final release report must
state which phases actually ran, failures and limitations; merely including
these scripts is not evidence that a workflow passed. Never globally prune
Docker, restore over current user data, or use these commands against production.

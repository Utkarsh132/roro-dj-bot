# RORO signed-in beta — locally prepared release

This folder is preparation, **not a live deployment or production verification**.
Every eligible account authenticated by the existing RORO website can use Copilot
once the operator explicitly enables it. No invitations, second login or manual
account grants are required. Suspensions, session expiry and ownership still apply.

Copilot is disabled in the supplied examples. The production database remains
authoritative: never upload a local database, account export, environment file or
media directory over the live installation. Keep existing account IDs, password
hashes, signing secrets, ownership and uploads. Historical release packages remain
separate and are not overwritten by this export.

## Layout

- `website/`: current website/native Copilot source, website-auth embedded client,
  design assets/fonts, generated Prisma client, migrations and Linux Docker build.
- `copilot-api/`: optional separate API, runtime knowledge/licensed pronunciation
  content, additive migrations, tested dependency constraints and FFmpeg image.
- `inference/`: project-owned authenticated native serving/control source only.
  No model weights, adapters, training data or Mac environment is included.
- `deployment/`: inactive HTTPS/private-connectivity examples; activation is explicit.
- `ops/preserve.py`: protected inventory/backup and new-isolated-target restore.
- `verification/verify_release.py`: read-only file/source/checksum verification.
- `evidence/`: sanitized local receipts. Private test accounts, transcripts,
  recordings, screenshots and raw evaluation captures are excluded.

Start with [DEPLOYMENT.md](DEPLOYMENT.md), [DATA-PRESERVATION.md](DATA-PRESERVATION.md)
and [INFERENCE.md](INFERENCE.md). [EMERGENCY-DISABLE.md](EMERGENCY-DISABLE.md) uses
the existing availability controls. [KNOWN-LIMITATIONS.md](KNOWN-LIMITATIONS.md)
separates local evidence from unverified server/device behavior.

`MANIFEST.json`, `SHA256SUMS` and the optional `-PREPARED.tar.gz.sha256` bind the
exported files. Verify them before use. A matching hash does not prove production
backups, external HTTPS, inference availability or capacity.

Nothing here authorizes upload, deployment, DNS/certificate replacement, public
tunnels, purchases or production changes.

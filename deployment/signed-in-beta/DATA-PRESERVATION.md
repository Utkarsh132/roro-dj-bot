# Protect existing accounts, conversations and uploads

The current production database and storage remain authoritative. This release
contains neither a replacement database nor user/password/media fixtures.
Production backup/restore verification is **pending**, because production has
not been contacted. Local synthetic drills establish only their recorded scope.

## Before an authorized deployment

Inventory actual database authority/version, Prisma and Alembic migration
histories, exact Compose project/volume IDs, storage driver/private object bucket,
Redis persistence/legacy jobs, current images/configuration and all writers.
Check free disk/inodes and backup/media/log/scratch growth. The server's70GB is
total space, not free backup capacity. Retain the rollback image and existing
certificate/secret configuration. Do not infer live names from sample files.

Use a fresh protected PostgreSQL `PGSERVICEFILE` with the existing connection
credentials. Keep it0600 outside the release. PostgreSQL16 client tools must be
compatible with the actual server. The helper never sources a shell `.env`, puts
passwords/URLs in command arguments, prints rows/credentials or connects on import.
It removes ambient PostgreSQL destination overrides. Example future commands:

```text
python ops/preserve.py inventory --service-file /operator/private/pg_service.conf --service website --media /verified/existing/media --config /verified/existing/website.env --output /operator/private/new-inventory
python ops/preserve.py backup --service-file /operator/private/pg_service.conf --service website --media /verified/existing/media --config /verified/existing/website.env --config /verified/existing/compose.yml --copilot-sqlite /verified/existing/copilot.db --writers-quiesced --output /operator/private/new-backup
```

These are instructions only, not commands run against production. Inventory all
configuration separately; do not assume the shown files are the complete live
set. For object storage use a verified provider-native private/versioned backup
and object manifests instead of pretending that a local media tar covers it.
Redis/legacy BullMQ state and database role/ACL configuration also need their
own inventoried backup if applicable; this helper does not claim to back them up.

The bundle writes an owner-only PostgreSQL custom dump, streaming table digests,
media tar/file hashes, exact protected config copies and optional consistent
SQLite backup. It compares source fingerprints again and fails if writes drift.
`--writers-quiesced` is an explicit operator attestation, not a programmatically
verified lock. Drain/stop ALL known writers in an authorized window, or use a
reviewed consistent multi-resource snapshot procedure. PostgreSQL sorting can
use scratch disk; measure it on large data and keep adequate free space.
Do not use this operation as a normal live-traffic benchmark. Partial artifacts
are retained privately on failure; no old backups are automatically pruned.

## Verify a new isolated restore

Create a NEW empty database in a protected rehearsal environment, with a separate
service whose host is loopback and database name starts `roro_restore_` followed
by at least8safe characters. The helper never creates/deletes a database, uses
`--clean`, resets data or restores over an existing/nonempty database.

```text
python ops/preserve.py restore-new --backup /operator/private/new-backup --service-file /operator/private/restore_service.conf --service rehearsal --output /operator/private/new-restore-evidence
```

It verifies dump/media checksums, every restored public-table row digest,
optional SQLite integrity/rows and configuration backup bytes. The new media
directory is private and archive symlinks/path traversal are refused. Config
secrets are not installed, activated or rotated. Compare immutable account IDs,
password-hash equality, ownership, conversations/citations and actual media
playback/seek using the restored application. Protect private restored data.
Copy the fresh backups off the failure domain securely and verify those checksums;
the tool explicitly does not claim that an off-host copy exists.

## Migration and rollback boundaries

Only reviewed pending Prisma/Alembic migrations may run, after the fresh restore
is verified and an authorized operator reconciles current live history. Preserve
all account/password/owner records and uploads; never seed production or merge
accounts by email/handle. Unknown newer migrations stop the release.

Rollback normally switches compatible application AND worker images using the
same current database and media, without down migrations. Never overwrite newer
production writes with an old snapshot merely to revert code. Recovery from real
data loss is a separate incident procedure requiring explicit authorization and
reconciliation of post-backup writes. Neither a local restore pass nor HTTP200
certifies this production procedure.

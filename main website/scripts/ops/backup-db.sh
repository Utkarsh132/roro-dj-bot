#!/usr/bin/env bash
#
# Dump the production Postgres database to a compressed file.
#
#   ./scripts/ops/backup-db.sh [output-directory]
#
# Run from the repository directory on the droplet, where .env and
# docker-compose.prod.yml live. Credentials come from .env — never pass a
# password on the command line, where it lands in shell history and in the
# process list of every other user on the box.
#
# This writes to the same droplet it is backing up, which is not a backup: a
# destroyed droplet takes the dump with it. Copy the file off the server (see
# BACKUP.md) or the strategy is theatre.

set -euo pipefail

COMPOSE_FILE="docker-compose.prod.yml"
OUT_DIR="${1:-./backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

if [[ ! -f "$COMPOSE_FILE" ]]; then
	echo "error: $COMPOSE_FILE not found. Run this from the repository root on the server." >&2
	exit 1
fi

if [[ ! -f .env ]]; then
	echo "error: .env not found; it holds POSTGRES_PASSWORD." >&2
	exit 1
fi

# Read only the one value needed, rather than sourcing the whole file.
#
# `source .env` executes it as shell. APP_NAME=RORO music is not valid shell and
# aborts the script; a value containing a backtick or $(...) would be executed
# outright. Compose parses .env with its own rules and does not care, so the file
# is correct as it stands — it is the sourcing that is wrong.
POSTGRES_PASSWORD="$(grep -m1 '^POSTGRES_PASSWORD=' .env | cut -d= -f2-)"

if [[ -z "$POSTGRES_PASSWORD" ]]; then
	echo "error: POSTGRES_PASSWORD is not set in .env" >&2
	exit 1
fi

mkdir -p "$OUT_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="$OUT_DIR/roro-${STAMP}.sql.gz"

echo "==> dumping to $OUT_FILE"

# --clean --if-exists so the dump can be restored over an existing database.
# PGPASSWORD is passed through the environment into the container, not baked
# into the command line.
docker compose -f "$COMPOSE_FILE" exec -T \
	-e PGPASSWORD="$POSTGRES_PASSWORD" \
	postgres \
	pg_dump --username=roro --dbname=roro --clean --if-exists \
	| gzip -9 >"$OUT_FILE.partial"

# Rename only after a clean exit, so an interrupted dump is never mistaken for
# a usable backup. `set -o pipefail` above makes a pg_dump failure fail the
# pipeline even though gzip succeeds.
mv "$OUT_FILE.partial" "$OUT_FILE"
chmod 600 "$OUT_FILE"

SIZE="$(du -h "$OUT_FILE" | cut -f1)"
echo "==> wrote $OUT_FILE ($SIZE)"

# A dump that is a few hundred bytes is an error message, not a database.
BYTES="$(wc -c <"$OUT_FILE")"
if [[ "$BYTES" -lt 1024 ]]; then
	echo "warning: dump is only ${BYTES} bytes — check it before trusting it." >&2
fi

echo "==> pruning dumps older than ${RETENTION_DAYS} days in $OUT_DIR"
find "$OUT_DIR" -name 'roro-*.sql.gz' -type f -mtime "+${RETENTION_DAYS}" -print -delete

echo "==> done. Copy this off the droplet — the server is not a backup."

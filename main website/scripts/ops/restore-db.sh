#!/usr/bin/env bash
#
# Restore a dump produced by backup-db.sh.
#
#   ./scripts/ops/restore-db.sh backups/roro-20260828T101500Z.sql.gz
#
# THIS OVERWRITES THE CURRENT DATABASE. The dump is taken with --clean
# --if-exists, so it drops each object before recreating it. Everything written
# since the dump is gone.
#
# Requires typing the confirmation phrase; there is no --force flag on purpose.

set -euo pipefail

COMPOSE_FILE="docker-compose.prod.yml"
DUMP="${1:-}"

if [[ -z "$DUMP" ]]; then
	echo "usage: $0 <dump.sql.gz>" >&2
	exit 1
fi

if [[ ! -f "$DUMP" ]]; then
	echo "error: $DUMP not found" >&2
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

cat <<WARNING

  About to restore:  $DUMP
  Into database:     roro  (via $COMPOSE_FILE)

  This DESTROYS the current contents of that database. Any account, track,
  order, licence or message created since the dump was taken will be lost.

  If you have not taken a fresh dump of the current state, stop and do that
  first — a restore is much easier to regret than to repeat.

WARNING

read -r -p 'Type "restore roro" to continue: ' CONFIRM
if [[ "$CONFIRM" != "restore roro" ]]; then
	echo "aborted."
	exit 1
fi

# Stop the app and worker first. Restoring under a live application means
# in-flight transactions hit tables that are being dropped, and the app caches
# rows that are about to stop existing.
echo "==> stopping app and worker"
docker compose -f "$COMPOSE_FILE" stop app worker

echo "==> restoring"
gunzip -c "$DUMP" \
	| docker compose -f "$COMPOSE_FILE" exec -T \
		-e PGPASSWORD="$POSTGRES_PASSWORD" \
		postgres \
		psql --username=roro --dbname=roro --set ON_ERROR_STOP=on

echo "==> restarting app and worker"
docker compose -f "$COMPOSE_FILE" start app worker

echo "==> waiting for health"
for _ in $(seq 1 30); do
	if docker compose -f "$COMPOSE_FILE" exec -T app \
		node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
		echo "==> healthy"
		exit 0
	fi
	sleep 5
done

echo "warning: app did not report healthy within 150s — check: docker compose -f $COMPOSE_FILE logs app" >&2
exit 1

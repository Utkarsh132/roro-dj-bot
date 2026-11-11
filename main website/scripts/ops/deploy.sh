#!/usr/bin/env bash
#
# Build, deploy, verify — and roll back automatically if the site is not
# actually serving afterwards.
#
#   ./scripts/ops/deploy.sh            build on this host, then deploy
#   ./scripts/ops/deploy.sh <image>    deploy an image that is already present
#
# Run on the droplet from the repository directory.
#
# This exists because a deploy once went out that compiled cleanly, passed the
# whole test suite, and then returned 500 on every page: a server component
# passed a function to a client component, which only fails when something
# actually renders. `docker compose up -d` reported success, health was green
# for a moment, and the site was down.
#
# So "did it deploy" is not the question this script answers. It asks whether
# real pages return 2xx afterwards, and puts the previous image back if they do
# not — because a rollback that waits for someone to notice is not a rollback.

set -euo pipefail

COMPOSE_FILE="docker-compose.prod.yml"
# -L through Caddy's http->https redirect, and -k because the cert is for
# the public hostname rather than 127.0.0.1. The earlier version asserted on
# the 308 itself and therefore passed while every page was returning 500.
BASE="${DEPLOY_BASE_URL:-http://127.0.0.1}"
CURL_OPTS=(-sS -L -k -m 25)

# Pages chosen to cover the distinct render paths, not to be exhaustive: the
# shared layout, a database-backed listing, the search page, an auth page and a
# static legal page. A fault in the header takes out all of them; a fault in one
# query takes out one.
SMOKE_PATHS=(/ /beats /services /search /signin /agb /api/health)

if [[ ! -f "$COMPOSE_FILE" || ! -f .env ]]; then
	echo "error: run this from the repository directory on the server." >&2
	exit 1
fi

PREVIOUS="$(grep -m1 '^RORO_IMAGE=' .env | cut -d= -f2-)"
if [[ -z "$PREVIOUS" ]]; then
	echo "error: RORO_IMAGE is not set in .env; nothing to roll back to." >&2
	exit 1
fi
echo "==> current image: $PREVIOUS"

TARGET="${1:-}"
if [[ -z "$TARGET" ]]; then
	TARGET="roro-app:$(date -u +%Y%m%d-%H%M)"
	echo "==> building $TARGET"
	docker compose -f "$COMPOSE_FILE" build app
	# compose build tags the image from the compose file, so retag it to the
	# dated name that makes a rollback target unambiguous later.
	docker tag "$(grep -m1 '^RORO_IMAGE=' .env | cut -d= -f2- | sed 's/.*/&/')" "$TARGET" 2>/dev/null || true
	BUILT="$(docker images --format '{{.Repository}}:{{.Tag}}' | head -1)"
	TARGET="${BUILT:-$TARGET}"
fi

if ! docker image inspect "$TARGET" >/dev/null 2>&1; then
	echo "error: image $TARGET is not present on this host." >&2
	exit 1
fi

rollback() {
	echo "!!! rolling back to $PREVIOUS"
	sed -i "s|^RORO_IMAGE=.*|RORO_IMAGE=$PREVIOUS|" .env
	docker compose -f "$COMPOSE_FILE" up -d app worker >/dev/null 2>&1
	for _ in $(seq 1 30); do
		curl -fsS -L -k -m 5 "$BASE/api/health" >/dev/null 2>&1 && break
		sleep 4
	done
	echo "!!! rolled back. The site is on $PREVIOUS."
}

echo "==> deploying $TARGET"
sed -i "s|^RORO_IMAGE=.*|RORO_IMAGE=$TARGET|" .env

# Migrations before the new code serves traffic. `migrate deploy` only applies
# pending migrations and never resets, so this is safe to repeat.
if ! docker compose -f "$COMPOSE_FILE" run --rm app npx prisma migrate deploy; then
	echo "error: migrations failed; not switching traffic." >&2
	rollback
	exit 1
fi

docker compose -f "$COMPOSE_FILE" up -d >/dev/null 2>&1

echo "==> waiting for health"
healthy=0
for _ in $(seq 1 45); do
	if curl -fsS -L -k -m 5 "$BASE/api/health" >/dev/null 2>&1; then healthy=1; break; fi
	sleep 4
done
if [[ "$healthy" -ne 1 ]]; then
	echo "error: never became healthy." >&2
	rollback
	exit 1
fi

echo "==> smoke test"
failed=()
for path in "${SMOKE_PATHS[@]}"; do
	code="$(curl "${CURL_OPTS[@]}" -o /dev/null -w '%{http_code}' "$BASE$path" || echo 000)"
	printf '    %-14s %s\n' "$path" "$code"
	# Only 2xx now: redirects are followed, so a 3xx here means a loop.
	[[ "$code" =~ ^2 ]] || failed+=("$path:$code")
done

if [[ ${#failed[@]} -gt 0 ]]; then
	echo "error: ${#failed[@]} route(s) failed: ${failed[*]}" >&2
	rollback
	exit 1
fi

echo "==> deployed $TARGET and verified ${#SMOKE_PATHS[@]} routes"

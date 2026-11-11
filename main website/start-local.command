#!/bin/bash
set -euo pipefail
umask 077
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.docker/bin:$PATH"
if ! command -v node >/dev/null 2>&1 && [[ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]]; then
  set +u
  . "${NVM_DIR:-$HOME/.nvm}/nvm.sh"
  set -u
fi
cd "$(dirname "$0")"
PROJECT_DIR="$(pwd -P)"
STATE_DIR="$PROJECT_DIR/.local"
mkdir -p "$STATE_DIR"
COMPOSE=(docker compose --project-name roro-main-live --file "$PROJECT_DIR/compose.local.yml")

fail() { printf '%s\n' "$*" >&2; exit 1; }
open_site() {
  if [[ "${RORO_LOCAL_NO_OPEN:-0}" != 1 ]]; then open http://localhost:3000; fi
}
project_process() {
  local pid="$1" role="$2" cwd command
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' || true)"
  [[ "$cwd" == "$PROJECT_DIR" ]] || return 1
  command="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  case "$role" in
    web) [[ "$command" == *next* ]] ;;
    worker) [[ "$command" == *src/lib/queue/worker.ts* ]] ;;
    launcher) [[ "$command" == *start-local.command* ]] ;;
    *) return 1 ;;
  esac
}
read_pid() {
  local file="$STATE_DIR/$1.pid" pid
  [[ -f "$file" ]] || return 1
  pid="$(cat "$file")"
  project_process "$pid" "$1" || return 1
  printf '%s\n' "$pid"
}
stop_tree() {
  local pid="$1" child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do stop_tree "$child"; done
  kill -TERM "$pid" 2>/dev/null || true
}

for program in node npm docker lsof; do
  command -v "$program" >/dev/null 2>&1 || fail "$program is missing. Install Node.js and Docker Desktop, then try again."
done
[[ -f .env ]] || fail 'The local .env file is missing. Restore the local configuration before starting.'

if existing_web="$(read_pid web)"; then
  printf '%s\n' 'The local website is already running at http://localhost:3000.'
  open_site
  exit 0
fi
if existing_launcher="$(read_pid launcher)"; then
  printf '%s\n' 'Another local launcher is already preparing the website. Keep its Terminal window open.'
  exit 0
fi
port_pid="$(lsof -nP -iTCP:3000 -sTCP:LISTEN -t 2>/dev/null | head -1 || true)"
if [[ -n "$port_pid" ]]; then
  if project_process "$port_pid" web; then
    printf '%s\n' "$port_pid" > "$STATE_DIR/web.pid"
    printf '%s\n' 'The local website is already running at http://localhost:3000.'
    open_site
    exit 0
  fi
  fail 'Port 3000 is already in use by another app. Stop that app and run this launcher again.'
fi

WEB_PID=''
WORKER_PID=''
cleanup() {
  local saved_status=$?
  trap - EXIT INT TERM HUP
  if [[ -n "$WEB_PID" ]] && project_process "$WEB_PID" web; then stop_tree "$WEB_PID"; fi
  if [[ -n "$WORKER_PID" ]] && project_process "$WORKER_PID" worker; then stop_tree "$WORKER_PID"; fi
  [[ -z "$WEB_PID" ]] || rm -f "$STATE_DIR/web.pid"
  [[ -z "$WORKER_PID" ]] || rm -f "$STATE_DIR/worker.pid"
  rm -f "$STATE_DIR/launcher.pid"
  exit "$saved_status"
}
printf '%s\n' "$$" > "$STATE_DIR/launcher.pid"
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

node -e 'const [major,minor]=process.versions.node.split(".").map(Number); if(major<20||(major===20&&minor<9)){console.error("Node.js 20.9 or newer is required; Node.js 24 is recommended.");process.exit(1)}'
if [[ ! -x node_modules/.bin/next || ! -x node_modules/.bin/tsx || ! -f node_modules/.package-lock.json ]] \
  || [[ package-lock.json -nt node_modules/.package-lock.json || package.json -nt node_modules/.package-lock.json ]]; then
  printf '%s\n' 'Installing the website dependencies…'
  npm ci --include=dev --no-audit --no-fund
fi

# Override inherited connection settings with this folder's local configuration.
# dotenv parses the file as data; nothing in .env is evaluated as shell code.
while IFS= read -r assignment; do export "$assignment"; done < <(
  node - <<'NODE'
const fs=require('node:fs');
const dotenv=require('dotenv');
const config=dotenv.parse(fs.readFileSync('.env'));
for(const [name,value] of Object.entries(config)) {
  if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)||value.includes('\n')||value.includes('\r')) continue;
  process.stdout.write(name+'='+value+'\n');
}
NODE
)
export NODE_ENV=development
node - <<'NODE'
function fail(message){console.error(message);process.exit(1)}
let database; try { database=new URL(process.env.DATABASE_URL); } catch {fail('The local database configuration is invalid.')}
if(!['localhost','127.0.0.1'].includes(database.hostname)||database.port!=='55434'||database.pathname!=='/roro') fail('The launcher only connects to the local database on port 55434.');
if(process.env.REDIS_URL){let redis;try{redis=new URL(process.env.REDIS_URL)}catch{fail('The local Redis configuration is invalid.')};if(!['localhost','127.0.0.1'].includes(redis.hostname)||redis.port!=='56380')fail('The launcher only connects to local Redis on port 56380.')}
if(process.env.STORAGE_DRIVER!=='local')fail('The local copy must use local media storage.');
if(process.env.APP_URL!=='http://localhost:3000')fail('APP_URL must be http://localhost:3000 for this launcher.');
NODE

if ! docker info >/dev/null 2>&1; then
  [[ "${RORO_LOCAL_NO_OPEN:-0}" != 1 ]] || fail 'Docker Desktop must already be ready when starting without opening apps.'
  printf '%s\n' 'Opening Docker Desktop…'
  open -a Docker || fail 'Open Docker Desktop, wait until it is ready, then try again.'
  attempts=0
  until docker info >/dev/null 2>&1; do
    attempts=$((attempts + 1))
    [[ "$attempts" -lt 45 ]] || fail 'Docker Desktop is still starting. Wait until it is ready and try again.'
    sleep 2
  done
fi
printf '%s\n' 'Starting the separate local database and Redis…'
"${COMPOSE[@]}" up -d --wait --wait-timeout 90
table_count="$("${COMPOSE[@]}" exec -T postgres psql -U roro -d roro -Atc "SELECT count(*) FROM pg_tables WHERE schemaname='public';")"
if [[ "$table_count" == 0 ]]; then
  [[ -s backups/live-database.dump ]] || fail 'The downloaded database backup is missing.'
  printf '%s\n' 'Restoring the downloaded database into the empty local database…'
  "${COMPOSE[@]}" exec -T postgres pg_restore --single-transaction --exit-on-error --no-owner --no-acl -U roro -d roro < backups/live-database.dump
fi
printf '%s\n' 'Preparing the database client and applying pending local migrations…'
./node_modules/.bin/prisma generate
./node_modules/.bin/prisma migrate deploy

for program in ffmpeg ffprobe; do
  if ! command -v "$program" >/dev/null 2>&1; then
    printf '%s\n' "$program is missing: browsing works, but audio uploads need ffmpeg installed." >&2
  fi
done
if WORKER_PID="$(read_pid worker)"; then
  printf '%s\n' 'Using the existing local background worker.'
else
  node "$PROJECT_DIR/node_modules/tsx/dist/cli.mjs" --conditions=react-server src/lib/queue/worker.ts --concurrency=2 --strict > "$STATE_DIR/worker.log" 2>&1 &
  WORKER_PID=$!
  printf '%s\n' "$WORKER_PID" > "$STATE_DIR/worker.pid"
  sleep 1
  kill -0 "$WORKER_PID" 2>/dev/null || fail 'The background worker could not start. See .local/worker.log.'
fi

printf '%s\n' 'Opening http://localhost:3000. Keep this Terminal window open; Control-C stops the website and worker.'
node "$PROJECT_DIR/node_modules/next/dist/bin/next" dev --hostname 127.0.0.1 --port 3000 &
WEB_PID=$!
printf '%s\n' "$WEB_PID" > "$STATE_DIR/web.pid"
if [[ "${RORO_LOCAL_NO_OPEN:-0}" != 1 ]]; then (sleep 2; open_site) & fi
wait "$WEB_PID"

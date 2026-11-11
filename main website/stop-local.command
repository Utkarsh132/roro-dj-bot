#!/bin/bash
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.docker/bin:$PATH"
cd "$(dirname "$0")"
PROJECT_DIR="$(pwd -P)"
STATE_DIR="$PROJECT_DIR/.local"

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
stop_tree() {
  local pid="$1" child
  for child in $(pgrep -P "$pid" 2>/dev/null || true); do stop_tree "$child"; done
  kill -TERM "$pid" 2>/dev/null || true
}
for role in launcher web worker; do
  file="$STATE_DIR/$role.pid"
  if [[ -f "$file" ]]; then
    pid="$(cat "$file")"
    if project_process "$pid" "$role"; then stop_tree "$pid"; fi
    rm -f "$file"
  fi
done
# Also handle a website started directly from this folder without a PID file.
for pid in $(lsof -nP -iTCP:3000 -sTCP:LISTEN -t 2>/dev/null || true); do
  if project_process "$pid" web; then stop_tree "$pid"; fi
done
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  docker compose --project-name roro-main-live --file "$PROJECT_DIR/compose.local.yml" stop
fi
printf '%s\n' 'The local website and services are stopped. Saved database data and media are preserved.'

#!/usr/bin/env bash
#
# Configure outbound email on the server, interactively.
#
#   ./scripts/ops/set-smtp.sh
#
# Run this ON THE DROPLET, from the repository directory.
#
# Why a script rather than "edit .env": the value is a URL containing a
# password, and every obvious way to set it has a sharp edge. Editing by hand
# in nano silently loses the change if you exit without writing. Passing it
# through `sed` breaks on the `|`, `&` and `/` characters that appear in
# generated SMTP keys. Typing it on a command line leaves the password in shell
# history and in the process list, where any other account on the box can read
# it.
#
# So: the value is read with echo disabled, never appears on a command line,
# and is written by a substitution that treats it as literal text.

set -euo pipefail

ENV_FILE=".env"
COMPOSE_FILE="docker-compose.prod.yml"

if [[ ! -f "$ENV_FILE" || ! -f "$COMPOSE_FILE" ]]; then
	echo "error: run this from the repository directory on the server (~/roro)." >&2
	exit 1
fi

cat <<'INTRO'

  Outbound email configuration
  ----------------------------
  Paste the SMTP URL from your provider. It looks like:

      smtps://LOGIN:KEY@smtp-relay.brevo.com:465

  Nothing is echoed as you paste, and the value is never written to your
  shell history.

INTRO

read -rsp "  SMTP URL: " SMTP_URL_INPUT
echo
read -rp "  Sender address (e.g. no-reply@roromusic.de): " SENDER

if [[ -z "$SMTP_URL_INPUT" ]]; then
	echo "error: nothing entered; .env unchanged." >&2
	exit 1
fi

# Shape check only — never the password. A wrong scheme is the single most
# common cause of "configured but nothing arrives".
if [[ ! "$SMTP_URL_INPUT" =~ ^smtps?:// ]]; then
	echo "error: the URL must begin with smtp:// or smtps://. .env unchanged." >&2
	exit 1
fi
if [[ ! "$SMTP_URL_INPUT" =~ @ ]]; then
	echo "error: no '@' found — the URL needs credentials and a host. .env unchanged." >&2
	exit 1
fi
if [[ -z "$SENDER" ]]; then
	echo "error: a sender address is required, or mail is rejected as spam." >&2
	exit 1
fi

cp -a "$ENV_FILE" "$ENV_FILE.bak.$(date -u +%Y%m%dT%H%M%SZ)"

# Written by Python, not sed: the value is passed through the environment and
# substituted as a literal, so a password containing | & / $ or a backslash
# cannot corrupt the file or execute anything.
SMTP_URL_INPUT="$SMTP_URL_INPUT" SENDER="$SENDER" python3 - <<'PY'
import os

path = ".env"
values = {
    "SMTP_URL": os.environ["SMTP_URL_INPUT"],
    "EMAIL_DRIVER": "smtp",
    "EMAIL_FROM": f'"RORO music <{os.environ["SENDER"]}>"',
}

lines = open(path).read().splitlines(True)
seen = set()
out = []
for line in lines:
    key = line.split("=", 1)[0].strip()
    if key in values:
        out.append(f"{key}={values[key]}\n")
        seen.add(key)
    else:
        out.append(line)
for key in values:
    if key not in seen:
        out.append(f"{key}={values[key]}\n")

open(path, "w").writelines(out)
print("  .env updated")
PY

chmod 600 "$ENV_FILE"

echo "  restarting app and worker (the worker is what actually sends)…"
docker compose -f "$COMPOSE_FILE" up -d app worker >/dev/null 2>&1

echo
echo "  configured — password masked:"
grep -E '^(EMAIL_DRIVER|EMAIL_FROM|SMTP_URL)=' "$ENV_FILE" \
	| sed -E 's|(://[^:]*:)[^@]*@|\1********@|' \
	| sed 's/^/    /'
echo
echo "  Next: request a password reset and confirm the mail arrives."

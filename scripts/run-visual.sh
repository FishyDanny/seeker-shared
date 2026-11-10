#!/usr/bin/env bash
# Load every screen in a real browser and fail on anything that did not render.
#
#   bash scripts/run-visual.sh
#
# ## Why this exists separately from run-smoke.sh
#
# `tsc -b` and `vite build` prove the code compiles. They prove nothing about
# what a person sees. None of these is visible to either:
#
#   - a null dereference during render, which yields an empty div and HTTP 200
#   - a panel rendered outside the conditional that was meant to gate it
#   - a control that was designed, styled, documented and never wired to
#     anything — which is exactly what this found on its first run, where
#     `createResetCode` was imported by the Accounts table and never called
#
# The suites in run-smoke.sh exercise the server. This exercises the thing the
# server is for.
#
# ## It runs against a copy
#
# Same posture as run-smoke.sh: a throwaway SEEKER_ROOT holding a copy of
# profiles/ and sync/, and a config/ with the real account file and session
# secret deliberately left out. The account it signs in as is created by the
# fixture, in the copy, and exists nowhere else.
#
# ## Why it is not in CI
#
# It needs a profile with real evaluations behind it, and `profiles/` and `sync/`
# are both gitignored — a CI checkout has neither. Rather than pass over empty
# screens, it refuses outright and says so. That is deliberate and is the whole
# lesson of docs/checks.md: this is a check whose value is entirely in what it
# looks at, so a run with nothing to look at is not a weaker pass, it is not a
# pass. Run it on a host that has the data, which is any host somebody is
# actually using.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-4455}"
SCRATCH="${TMPDIR:-/tmp}/seeker-visual-$$"
cd "$ROOT"

cleanup() {
  set +e
  [ -n "${SRV:-}" ] && kill "$SRV" 2>/dev/null
  rm -rf "$SCRATCH"
}
trap cleanup EXIT

free_port() {
  local port="$1" held=""
  if command -v powershell.exe >/dev/null 2>&1; then
    held=$(powershell.exe -NoProfile -Command "(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess)" 2>/dev/null | tr -d '\r' || true)
  elif command -v lsof >/dev/null 2>&1; then
    held=$(lsof -ti ":$port" 2>/dev/null || true)
  fi
  if [ -n "$held" ]; then
    echo "port $port is held by pid $held; stopping it"
    if command -v powershell.exe >/dev/null 2>&1; then
      powershell.exe -NoProfile -Command "Stop-Process -Id $held -Force" >/dev/null 2>&1 || true
    else
      kill -9 $held 2>/dev/null || true
    fi
    sleep 2
  fi
}
free_port "$PORT"

echo "building the dashboard"
(cd dashboard && npm run build >/dev/null 2>&1)

echo "copying profiles/ and sync/ into $SCRATCH"
mkdir -p "$SCRATCH/config"
[ -d profiles ] && cp -r profiles "$SCRATCH/profiles"
[ -d sync ] && cp -r sync "$SCRATCH/sync"
# Everything from config/ EXCEPT the real account file, the real session secret
# and the throttle counters. Those are per-host credentials and per-host state;
# a fixture that copied them would be signing in against real accounts.
for f in config/*; do
  b="$(basename "$f")"
  case "$b" in users.json|session-secret|sign-in-attempts.json) continue ;; esac
  cp -r "$f" "$SCRATCH/config/$b"
done

# The presence assertion, beside the absence assertion, for the reason in
# docs/checks.md. A visual pass over an empty tree renders empty screens and
# reports nothing wrong with them.
if [ ! -d "$SCRATCH/profiles" ] || [ -z "$(ls -A "$SCRATCH/profiles" 2>/dev/null)" ]; then
  echo "no profiles were copied — there is nothing for these screens to show, and a"
  echo "clean run would mean nothing. Refusing."
  exit 1
fi

# Open registration and a working transport, so the sign-in screen's two
# self-service paths are exercised rather than merely compiled.
#
# The transport is real, not stubbed: `pipeline/test/fake-mail.mjs` obeys the
# whole SEEKER_MAIL_COMMAND contract and appends each message to a file. That
# means the reset test reads the code out of a message the server actually sent
# through the actual send path, rather than asserting that a function was
# called. A stub inside the server would have proved nothing about `mail.ts`.
#
# The CLOSED case -- no Register link, no reset-by-email -- is asserted in
# server/test/self-serve.test.ts instead, because a shell script cannot change a
# running server's environment and starting a second one to check that two
# booleans are false is not worth the minute.
MAILBOX="$SCRATCH/outbox.jsonl"
: > "$MAILBOX"

# Both paths converted for the process that will actually open them.
#
# The server spawns the transport with node.exe, and under Git Bash $PWD is
# `/c/Users/...` -- a real path to this shell and nothing at all to Node. The
# spawn failed with ENOENT, mail.ts reported it to the server log exactly as
# designed, and the test saw an empty outbox, which reads as "the reset flow
# sends nothing" rather than as "the harness passed a bad path".
#
# cygpath -m gives `C:/Users/...`, which both halves understand. Absent on a
# real Unix host, where the path was already right.
MAILER="$PWD/pipeline/test/fake-mail.mjs"
if command -v cygpath >/dev/null 2>&1; then
  MAILER="$(cygpath -m "$MAILER")"
  MAILBOX="$(cygpath -m "$MAILBOX")"
fi
export SEEKER_MAIL_OUTBOX="$MAILBOX"

echo "starting the server on $PORT against the copy"
SEEKER_ROOT="$SCRATCH" PORT="$PORT" SEEKER_SERVICE_TOKEN= \
  SEEKER_OPEN_REGISTRATION=1 \
  SEEKER_MAIL_COMMAND="node $MAILER" \
  SEEKER_MAIL_OUTBOX="$MAILBOX" \
  npx --prefix server tsx server/src/index.ts > "$SCRATCH/server.log" 2>&1 &
SRV=$!

for _ in $(seq 1 40); do
  if curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then break; fi
  sleep 1
done
if ! curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
  echo "the server never came up:"
  cat "$SCRATCH/server.log"
  exit 1
fi

CODE="$(grep -o 'First-run code: [A-F0-9]*' "$SCRATCH/server.log" | head -1 | awk '{print $3}' || true)"
if [ -z "$CODE" ]; then
  echo "no first-run code in the server log, so the fixture cannot create its account:"
  cat "$SCRATCH/server.log"
  exit 1
fi

RC=0
export BASE="http://127.0.0.1:$PORT" CODE
# The join suite mints its own invite, so it needs the scratch root the server
# is reading. Exported rather than recomputed, because two guesses at the same
# path is one guess too many.
export SEEKER_SCRATCH="$SCRATCH"
( cd pipeline && node test/visual.mjs ) || RC=1
( cd pipeline && node test/reset-flow.mjs ) || RC=1
( cd pipeline && node test/join-flow.mjs ) || RC=1
( cd pipeline && node test/signin-flow.mjs ) || RC=1
( cd pipeline && node test/newcomer.mjs ) || RC=1

if [ "$RC" -eq 0 ]; then
  echo ""
  echo "all five browser suites passed: screens, reset flow, join flow, sign-in, newcomer"
fi
exit "$RC"

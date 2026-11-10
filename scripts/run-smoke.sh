#!/usr/bin/env bash
# Run the smoke suites against a throwaway tree.
#
#   bash scripts/run-smoke.sh
#
# Nothing real is touched. `SEEKER_ROOT` points the server's profiles, sync and
# config directories at a temporary directory, so the suites can run on the
# machine they matter on — which is the one that has real accounts on it.
#
# Before this, running them meant moving `config/users.json` aside by hand,
# running, and putting it back: five steps where a crash in the middle lost the
# account file and signed everybody out. Nobody was ever going to do that
# routinely, which meant the tests protecting the auth boundary were the tests
# least likely to be run.
#
# The fixtures still refuse to run when a `config/users.json` exists under the
# root they were given. That is not redundant with the scratch root — it is what
# catches the run where somebody forgot to set one.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-4399}"
SCRATCH="$(mktemp -d)"
cd "$ROOT"

cleanup() {
  local status=$?
  set +e
  # What the server said, whenever this script is leaving unhappy.
  #
  # In the EXIT trap rather than at the end of the script, because the end of
  # the script is not where a bad run stops. `set -e` is on, so the first curl
  # after a dead server exits 7 and takes the whole script with it -- which is
  # exactly what happened the first time a crash was investigated: the client's
  # "fetch failed" was printed, the server's own stack trace sat unread in
  # $SCRATCH, and $SCRATCH was then deleted by this function.
  if [ "$status" -ne 0 ] || [ "${RC:-0}" -ne 0 ]; then
    if [ -s "$SCRATCH/server.log" ]; then
      echo ""
      echo "--- the test server's output (last 40 lines) ---"
      tail -40 "$SCRATCH/server.log"
    fi
    if [ -s "$SCRATCH/boot.log" ]; then
      echo "--- the bootstrap server's output (last 20 lines) ---"
      tail -20 "$SCRATCH/boot.log"
    fi
    # Was it killed rather than crashed? An out-of-memory kill leaves no stack
    # anywhere in the process's own output, so an empty server.log beside a dead
    # server is exactly the case these two lines exist to tell apart. Issue #39.
    if command -v free >/dev/null 2>&1; then
      echo "--- memory at exit ---"
      free -m 2>/dev/null | head -3
    fi
    if command -v dmesg >/dev/null 2>&1; then
      oom="$(dmesg 2>/dev/null | grep -ci 'out of memory\|oom-kill' || true)"
      if [ "${oom:-0}" != "0" ]; then
        echo "--- the kernel reports $oom OOM line(s); the server was killed, not crashed ---"
        dmesg 2>/dev/null | grep -i 'out of memory\|oom-kill' | tail -5
      else
        echo "--- no OOM lines in dmesg (or dmesg unreadable), so a kill is not the explanation ---"
      fi
    fi
  fi
  [ -n "${SRV:-}" ] && kill "$SRV" 2>/dev/null
  [ -n "${BOOT_SRV:-}" ] && kill "$BOOT_SRV" 2>/dev/null
  rm -rf "$SCRATCH"
}
trap cleanup EXIT

# Snapshot the three real directories before anything starts. Compared against a
# second snapshot at the end; see the note beside that comparison for why this
# does not use git.
#
# config/ is hashed byte for byte, because `config/users.json` is the file this
# whole script exists to protect and a rewrite that happened to land on the same
# length would otherwise compare equal. profiles/ and sync/ are compared on size
# and path, which is several thousand files and has to stay cheap.
manifest() {
  [ -d config ] && find config -type f -exec md5sum {} + 2>/dev/null
  for dir in profiles sync; do
    [ -d "$dir" ] || continue
    find "$dir" -type f -exec ls -ld {} + 2>/dev/null | awk '{print $5, $NF}'
  done
  return 0
}

BEFORE="$SCRATCH/before.txt"
manifest | sort > "$BEFORE"

# A previous run's server can outlive the shell that started it: killing npm
# leaves the child holding the port, and the next run then tests the OLD code
# while reporting passes against routes it does not have. That happened once and
# cost half an hour, so it is checked rather than assumed.
#
# Both ports need it. When only the first was checked, a zombie on the second
# meant the bootstrap server never started, and the failure was invisible for
# the reason in the next comment.
free_port() {
  local port="$1" held=""
  if command -v powershell.exe >/dev/null 2>&1; then
    held=$(powershell.exe -NoProfile -Command "(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess)" 2>/dev/null | tr -d '\r' || true)
    if [ -n "$held" ]; then
      echo "port $port is held by pid $held; stopping it"
      powershell.exe -NoProfile -Command "Stop-Process -Id $held -Force" >/dev/null 2>&1 || true
      sleep 2
    fi
  elif command -v lsof >/dev/null 2>&1; then
    held=$(lsof -ti ":$port" 2>/dev/null || true)
    if [ -n "$held" ]; then
      echo "port $port is held by pid $held; stopping it"
      kill -9 $held 2>/dev/null || true
      sleep 1
    fi
  fi
}

free_port "$PORT"
free_port "$((PORT + 1))"

mkdir -p "$SCRATCH/config" "$SCRATCH/profiles" "$SCRATCH/sync"
export SEEKER_ROOT="$SCRATCH"
# Never inherit a real service token into a test run: it would let the suite
# reach a principal that bypasses profile ownership, and every isolation
# assertion below would pass for the wrong reason.
export SEEKER_SERVICE_TOKEN=""

echo "scratch root: $SCRATCH"

cd server
npx tsx test/fixtures.ts up
PORT="$PORT" npx tsx src/index.ts > "$SCRATCH/server.log" 2>&1 &
SRV=$!

for _ in $(seq 1 40); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/api/health" && break
  sleep 1
done
RC=0
if ! curl -s -o /dev/null "http://127.0.0.1:$PORT/api/health"; then
  echo "the test server never came up:"
  tail -20 "$SCRATCH/server.log"
  exit 1
fi

BASE="http://127.0.0.1:$PORT" node test/auth.smoke.mjs || RC=$?

# A dead server makes every curl below exit 7, and `set -e` would end the run
# there -- before the suites that would say more about what died.
if ! curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/api/health"; then
  echo ""
  echo "the server is no longer answering; it died during the auth suite."
  echo "the remaining suites are skipped because they would all fail the same way."
  RC=1
  SRV_ALIVE=no
  exit $RC
fi

# The MCP suite drives mcp/seeker-mcp.mjs over stdio the way Claude Code would,
# so it needs the script path, a server to talk to, and a token belonging to an
# account that owns a profile. It mints its own rather than reusing one, so a
# failure here is never a stale-credential mystery.
curl -s -c "$SCRATCH/jar" -X POST "http://127.0.0.1:$PORT/api/auth/login" \
  -H 'content-type: application/json' \
  -d '{"username":"smoke_a","password":"smoke-test-password-a"}' >/dev/null
MCP_TOKEN=$(
  curl -s -b "$SCRATCH/jar" -X POST "http://127.0.0.1:$PORT/api/auth/tokens" \
    -H 'content-type: application/json' -d '{"name":"smoke-mcp"}' |
    node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s).token||'')}catch{}})"
)
if [ -z "$MCP_TOKEN" ]; then
  echo "  could not mint an MCP token; the MCP suite did not run"
  RC=1
else
  SEEKER_URL="http://127.0.0.1:$PORT" SEEKER_TOKEN="$MCP_TOKEN" \
    node test/mcp.smoke.mjs "$ROOT/mcp/seeker-mcp.mjs" || RC=$?
fi

# The storage suite breaks directories under the scratch root and checks the
# answers are not cheerful empties. It needs SEEKER_ROOT, and refuses to run
# without it rather than risk doing that to a real install.
SEEKER_ROOT="$SCRATCH" BASE="http://127.0.0.1:$PORT" node test/storage.smoke.mjs || RC=$?
SEEKER_ROOT="$SCRATCH" BASE="http://127.0.0.1:$PORT" node test/reads.smoke.mjs || RC=$?

# The digest builder, which needs no server: it is a function from accounts and
# a signals file to text. Asserted here rather than over HTTP because the thing
# worth asserting is what the text may not contain.
# Every *.test.ts and *.test.mjs in server/test and pipeline/test, found by glob.
# Eight files were once written and never added to a list here, so they ran
# nowhere. run-unit.mjs refuses to pass if it finds fewer files than git knows.
node test/run-unit.mjs || RC=$?
( cd ../pipeline && node test/run-unit.mjs ) || RC=$?

# The storage comparison behind #37 step 4. Needs no server either: it writes its
# own scratch profile and compares it against a store. The half that needs a real
# database runs only when SEEKER_DUALREAD_TEST_URL is set, and prints a visible
# SKIP when it is not -- CI sets it, a workstation usually does not.

# Invitations and the consent they carry. Pure: no server, no database.

# Gmail: the consent gate and the token contract. No network — every assertion
# is about what happens before Google is reached, deliberately, so CI never
# makes an unauthenticated request to somebody else's service.

# The two open doors: public signup and forgot-password. Every property that
# keeps them safe is a property of the handlers, because nothing authenticates
# the caller -- so the identical-answer guarantee, the separate rate-limit
# namespace and the username-to-slug stripping are all asserted here. It
# spawns profile-new.ts once, for real, because "the account owns a directory
# that exists" is the difference between a signup and a waiting list.
# The two hashPlan implementations, compared against each other. If they drift,
# nothing throws: the authorise endpoint either refuses every plan that has not
# changed, or accepts one that has.
# The verbatim-section editor, which writes USER.md. The property under test is
# that everything outside the named span is byte-identical afterwards.

# Tracks. The allowlists are asserted against real job titles from the
# classifications each track sweeps, because a pattern that compiles and claims
# the wrong half of a job board raises nothing at all -- it just fills the
# scoring queue with retail banking.
( cd ../pipeline && npx tsx test/end-to-end.mjs ) || RC=$?

# Turning what somebody types into a pre-filter. Pure: the risk is a keyword
# with a regex character in it producing a pattern that compiles and matches
# nothing, which looks exactly like a quiet job market.

# Asked while it is still up, because the answer is only interesting when a
# suite failed and the whole question is whether the server survived the run.
SRV_ALIVE=no
curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$PORT/api/health" && SRV_ALIVE=yes

kill "$SRV" 2>/dev/null || true
SRV=""

# ---------------------------------------------------------------------------
# The first-run suite needs its own server, because it needs an install with NO
# accounts — which is precisely what the suite above spends its time creating.
#
# It also needs the one-time bootstrap code, which is generated per process and
# printed to the log. Reading it back out of the log is the only way to get it,
# and is exactly what a person does.
# ---------------------------------------------------------------------------
BOOT_ROOT="$SCRATCH/first-run"
BOOT_PORT=$((PORT + 1))
mkdir -p "$BOOT_ROOT/config" "$BOOT_ROOT/sync" \
         "$BOOT_ROOT/profiles/adopt_me" "$BOOT_ROOT/profiles/not_mine"
for slug in adopt_me not_mine; do
  printf '{"name":"%s","label":"%s"}\n' "$slug" "$slug" > "$BOOT_ROOT/profiles/$slug/search.json"
  printf '# USER.md\n\n## Operator Profile\n\n- Name: %s\n' "$slug" > "$BOOT_ROOT/profiles/$slug/USER.md"
  mkdir -p "$BOOT_ROOT/sync/$slug/jobs" "$BOOT_ROOT/sync/$slug/raw"
done

SEEKER_ROOT="$BOOT_ROOT" PORT="$BOOT_PORT" npx tsx src/index.ts > "$SCRATCH/boot.log" 2>&1 &
BOOT_SRV=$!
for _ in $(seq 1 40); do
  curl -s -o /dev/null "http://127.0.0.1:$BOOT_PORT/api/health" && break
  sleep 1
done

# `|| true` is load-bearing. Under `set -e`, an assignment whose command
# substitution fails takes the whole script down — silently, halfway through,
# having already printed passes for everything before it. That is exactly what
# happened when a zombie held the bootstrap port: grep found no code, the script
# vanished, and the run looked like a clean pass with one suite simply absent.
BOOT_CODE=$(grep -oE 'First-run code: [0-9A-F]+' "$SCRATCH/boot.log" 2>/dev/null | head -1 | awk '{print $3}' || true)
if [ -z "${BOOT_CODE:-}" ]; then
  echo "  could not read the first-run code from the log; the bootstrap suite did not run"
  tail -20 "$SCRATCH/boot.log"
  RC=1
else
  BASE="http://127.0.0.1:$BOOT_PORT" BOOTSTRAP_CODE="$BOOT_CODE" \
    node test/bootstrap.smoke.mjs || RC=$?
fi
kill "$BOOT_SRV" 2>/dev/null || true

# Proof rather than assertion. The whole argument for this script is that it
# cannot touch the live account file, and the cheapest way to keep that true is
# to check it every run rather than to rely on the reasoning staying correct.
#
# This used to be `git status --porcelain config/ profiles/ sync/`, and it was
# the vacuous pass this repository keeps shipping — rule 1 of docs/checks.md,
# broken in the script that exists to prove something did not happen:
#
#   - `profiles/` and `sync/` are BOTH gitignored, so a real modification under
#     either produces no porcelain line at all. The check could not see the two
#     directories it most needed to watch.
#   - In a CI checkout neither path exists, so git errors on the pathspec,
#     `2>/dev/null` swallows the message, the output is empty, and the check
#     passes over nothing. It has never once run in CI.
#
# So it takes its own manifest instead: every file under the three paths, with
# its size and mtime, before and after. Independent of git and of what is
# ignored. And the presence assertion sits beside the absence assertion, because
# an empty manifest compared against an empty manifest is equal.
cd "$ROOT"
if [ ! -s "$BEFORE" ]; then
  echo ""
  echo "WARNING: the before-manifest is empty, so 'nothing was written' proves nothing."
  echo "         Expected files under config/, profiles/ or sync/ and found none."
  RC=1
else
  manifest | sort > "$SCRATCH/after.txt"
  if ! diff -q "$BEFORE" "$SCRATCH/after.txt" >/dev/null 2>&1; then
    echo ""
    echo "WARNING: the run changed files under config/, profiles/ or sync/:"
    diff "$BEFORE" "$SCRATCH/after.txt" | head -40
    RC=1
  fi
fi

echo ""
echo "nothing outside $SCRATCH was written ($(wc -l < "$BEFORE" | tr -d ' ') files watched)"

# The server log itself is dumped by the EXIT trap, which fires however this
# script leaves. This says only whether the server outlived the suites, which is
# the first fork in reading that log: still answering means an assertion failed,
# gone means it crashed and the stack above is the reason.
if [ "$RC" -ne 0 ]; then
  if [ "$SRV_ALIVE" = yes ]; then
    echo "--- the server was still answering /api/health when the suites ended ---"
  else
    echo "--- the server was NOT answering /api/health when the suites ended ---"
  fi
fi

if [ "$RC" -eq 0 ]; then
  # Counted from the list, not typed. This said "ten" for a run that had
  # eleven suites in it, because adding one meant remembering to edit a
  # number in a sentence -- and a summary that undercounts is a summary
  # somebody reads as complete.
  SUITES="auth, mcp, storage, reads, every server/test and pipeline/test unit file (run-unit.mjs), end-to-end, search, bootstrap"
  N=$(echo "$SUITES" | tr ',' '
' | wc -l | tr -d ' ')
  echo "all $N suites passed: $SUITES"
fi
exit $RC

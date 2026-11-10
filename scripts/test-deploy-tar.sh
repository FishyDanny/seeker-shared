#!/bin/bash
# Does deploy-pi.mjs's --push-profiles / --pull-profiles pipeline actually behave?
#
#   bash scripts/test-deploy-tar.sh /tmp/seeker-tar-test
#
# It runs the same tar invocation `moveOperatorPaths` builds, against scratch
# directories, and answers three questions that reasoning cannot settle:
#
#   1. Does --exclude match the member name BEFORE --transform renames it?
#      (If not, users.json ships and the exclusion is decorative.)
#   2. Does the destination's own users.json survive a swap that replaces the
#      whole config directory?
#   3. Does a FAILED extract leave the destination untouched?
#
# Question 3 is why this exists. The first version of the preserve step joined its
# shell blocks with ';', which terminates the list -- so the swap ran whether or
# not the extract before it had succeeded, and a corrupt transfer moved the live
# profiles/ aside and replaced it with nothing. This test fails against that
# version and passes against the '&&' one. A destructive path with no test is a
# path nobody can change safely.

set -u
# Scratch directory to work in. Defaults to a fresh temporary one, so the script
# can be run with no arguments — by a person, and by CI, which is the whole
# reason it has a default now. It removes and recreates whatever it is given, so
# an argument is a deletion: keeping the no-argument case safe matters.
ROOT="${1:-$(mktemp -d)}"
SRC="$ROOT/src"
DST="$ROOT/dst"
pass=0; fail=0
check() { if [ "$2" = "ok" ]; then pass=$((pass+1)); echo "  PASS  $1"; else fail=$((fail+1)); echo "  FAIL  $1 — $2"; fi; }

rm -rf "$ROOT"; mkdir -p "$SRC/profiles/alice" "$SRC/config" "$DST/profiles/bob" "$DST/config"
echo "SOURCE alice"        > "$SRC/profiles/alice/USER.md"
echo "SOURCE seeker.json"  > "$SRC/config/seeker.json"
echo "SOURCE-USERS"        > "$SRC/config/users.json"
echo "SOURCE-SECRET"       > "$SRC/config/session-secret"
echo "DEST bob"            > "$DST/profiles/bob/USER.md"
echo "DEST seeker.json"    > "$DST/config/seeker.json"
echo "DEST-USERS-KEEP"     > "$DST/config/users.json"
echo "DEST-SECRET-KEEP"    > "$DST/config/session-secret"

NAMES="profiles config"
PRESERVE='if [ -f config/users.json ]; then mkdir -p $(dirname config.incoming/users.json) && cp -p config/users.json config.incoming/users.json; fi && if [ -f config/session-secret ]; then mkdir -p $(dirname config.incoming/session-secret) && cp -p config/session-secret config.incoming/session-secret; fi'
SWAP='rm -rf profiles.previous && mv profiles profiles.previous && mv profiles.incoming profiles && rm -rf profiles.previous && rm -rf config.previous && mv config config.previous && mv config.incoming config && rm -rf config.previous'

echo ""
echo "1. Does --exclude match before --transform renames?"
tar --force-local -czf "$ROOT/stream.tgz" -C "$SRC" \
  --exclude=config/users.json --exclude=config/session-secret \
  --transform='s|^profiles|profiles.incoming|' --transform='s|^config|config.incoming|' \
  $NAMES 2>/dev/null
LISTED=$(tar --force-local -tzf "$ROOT/stream.tgz")
# Guard against the vacuous pass. With an empty archive, "users.json is not in
# the listing" is true and means nothing -- which is exactly how this test
# reported green while tar was failing outright. Every check below rests on
# the archive having content, so that is asserted first.
[ -n "$LISTED" ] && check "the archive is not empty" ok || check "the archive is not empty" "tar produced nothing"
echo "$LISTED" | grep -q "users.json" && check "users.json excluded from the stream" "it is IN the stream" || check "users.json excluded from the stream" ok
echo "$LISTED" | grep -q "session-secret" && check "session-secret excluded" "it is IN the stream" || check "session-secret excluded" ok
echo "$LISTED" | grep -q "config.incoming/seeker.json" && check "transform renamed config -> config.incoming" ok || check "transform renamed config -> config.incoming" "not renamed: $LISTED"

echo ""
echo "2. Does the preserved file survive the swap?"
( cd "$DST" && rm -rf profiles.incoming config.incoming && tar --force-local -xzf "$ROOT/stream.tgz" -C "$DST" && eval "$PRESERVE" && eval "$SWAP" ) >/dev/null 2>&1
[ "$(cat "$DST/config/users.json" 2>/dev/null)" = "DEST-USERS-KEEP" ] && check "the destination kept its own users.json" ok || check "the destination kept its own users.json" "got '$(cat "$DST/config/users.json" 2>/dev/null)'"
[ "$(cat "$DST/config/session-secret" 2>/dev/null)" = "DEST-SECRET-KEEP" ] && check "the destination kept its own session-secret" ok || check "the destination kept its own session-secret" "got '$(cat "$DST/config/session-secret" 2>/dev/null)'"
[ "$(cat "$DST/config/seeker.json" 2>/dev/null)" = "SOURCE seeker.json" ] && check "seeker.json WAS replaced by the source" ok || check "seeker.json WAS replaced by the source" "got '$(cat "$DST/config/seeker.json" 2>/dev/null)'"
[ -f "$DST/profiles/alice/USER.md" ] && check "the source profile arrived" ok || check "the source profile arrived" "missing"
[ -d "$DST/profiles/bob" ] && check "the destination-only profile was removed (replace, not merge)" "bob survived" || check "the destination-only profile was removed (replace, not merge)" ok

echo ""
echo "3. Does a FAILED extract leave the destination untouched?"
rm -rf "$DST"; mkdir -p "$DST/profiles/bob" "$DST/config"
echo "DEST bob"        > "$DST/profiles/bob/USER.md"
echo "DEST-USERS-KEEP" > "$DST/config/users.json"
# A corrupt stream: tar fails, so everything after && must not run.
echo "not a tarball" > "$ROOT/corrupt.tgz"
( cd "$DST" && rm -rf profiles.incoming config.incoming && tar --force-local -xzf "$ROOT/corrupt.tgz" -C "$DST" && eval "$PRESERVE" && eval "$SWAP" ) >/dev/null 2>&1
[ -f "$DST/profiles/bob/USER.md" ] && check "a failed extract left profiles/ in place" ok || check "a failed extract left profiles/ in place" "profiles/bob is GONE"
[ "$(cat "$DST/config/users.json" 2>/dev/null)" = "DEST-USERS-KEEP" ] && check "a failed extract left users.json in place" ok || check "a failed extract left users.json in place" "GONE"
[ ! -d "$DST/profiles.previous" ] && check "no half-swapped .previous left behind" ok || check "no half-swapped .previous left behind" "profiles.previous exists"

echo ""
echo "  $pass passed, $fail failed"
[ "$fail" -eq 0 ]

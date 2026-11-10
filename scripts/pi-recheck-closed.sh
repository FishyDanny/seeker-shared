#!/bin/sh
# Check whether older scored roles are still advertised, for every owned profile.
#
# Run by seeker-recheck.timer at 03:30, inside the pipeline container. It has its
# own timer because the morning run already reaches its four-hour limit
# (TimeoutStartSec=4h; on 13 and 14 October 2026 the autopilot finished four
# hours and twenty to forty minutes in), and twenty minutes of page loads after
# it would have had systemd kill the run before its report. 03:30 is the quiet
# window: the last apply cycle ends around midnight and the mailbox is read at
# 07:15.
#
# Each profile gets a minute budget (RECHECK_MAX_MINUTES) under the unit's hour,
# and one profile's failure never stops another's. Writes scored-liveness.json
# per profile and nothing else; see pipeline/src/recheck-closed.ts.

set -u

log() {
  echo "[recheck-closed] $(date '+%Y-%m-%d %H:%M:%S') $*"
}

cd /app/pipeline || exit 1

OWNED=$(npm run --silent profiles:owned) || {
  log "FAILED: could not read who owns which profile (config/users.json). Nothing was checked."
  exit 1
}

COUNT=0
STATUS=0
for slug in $OWNED; do
  [ -f "/app/profiles/$slug/USER.md" ] || continue
  COUNT=$((COUNT + 1))
  log "START $slug"
  if RECHECK_MAX_MINUTES="${RECHECK_MAX_MINUTES:-25}" npm run --silent recheck-closed -- --profile "$slug"; then
    log "OK    $slug"
  else
    rc=$?
    log "FAIL  $slug (exit $rc) - what it learned before stopping is kept"
    STATUS=1
  fi
done

# Zero is a failure, not a quiet night: a bind mount that did not attach looks
# exactly like nothing to check.
if [ "$COUNT" -eq 0 ]; then
  log "FAILED: no owned profile with a USER.md was found. Nothing was checked."
  exit 1
fi
log "===== checked $COUNT profile(s) ====="
exit $STATUS

#!/bin/sh
# Label new mail in each owned profile's job mailbox (step 9d).
#
# Run by seeker-mail-label.timer every fifteen minutes, inside the pipeline
# container:
#
#   docker compose run --rm -T pipeline sh /app/scripts/pi-mail-label.sh
#
# Each new Inbox message gets one of seven coloured Gmail labels, and the ones
# that ask for something a star; see pipeline/src/mail-label.ts. `--then-scan`
# runs step 9 and 9c straight away when an interview, assessment or offer
# lands, so it reaches the To do page within minutes rather than at the next
# scan -- on 6 October 2026 an invitation arrived at 11:23 and its sessions
# were full by 16:42, and step 9 saw it the next morning.
#
# A profile whose mailbox nothing names, or that no account owns, is skipped by
# mail-label.ts itself and exits 0. One profile's failure never stops another's.
# Exit 4 is another run still going (a long catch-up, or the last timer's), and
# is not a failure.

set -u

log() {
  echo "[mail-label] $(date '+%Y-%m-%d %H:%M:%S') $*"
}

cd /app/pipeline || exit 1

OWNED=$(npm run --silent profiles:owned) || {
  log "FAILED: could not read who owns which profile (config/users.json). Nothing was labelled."
  exit 1
}

COUNT=0
STATUS=0
for slug in $OWNED; do
  [ -f "/app/profiles/$slug/USER.md" ] || continue
  COUNT=$((COUNT + 1))
  npm run --silent mail-label -- --profile "$slug" --then-scan
  rc=$?
  case "$rc" in
    0) ;;
    4) log "SKIP  $slug: another labelling run holds the lock" ;;
    *) log "FAIL  $slug (exit $rc) - what was labelled before it stopped is recorded"; STATUS=1 ;;
  esac
done

# Zero is a failure, not a quiet inbox: a bind mount that did not attach looks
# exactly like nothing to label.
if [ "$COUNT" -eq 0 ]; then
  log "FAILED: no owned profile with a USER.md was found. Nothing was labelled."
  exit 1
fi
exit $STATUS

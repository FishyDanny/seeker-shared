#!/bin/sh
# Read the mailbox for every profile. Runs on seeker-host, inside the pipeline
# container, on its own timer.
#
#   docker compose run --rm pipeline sh /app/scripts/pi-email-scan.sh
#
# ## Why this is separate from pi-daily.sh
#
# pi-daily.sh runs this step too, first, before the heartbeat. But that whole
# script is a large commitment: it scrapes four boards, walks apply wizards, and
# is gated behind a live SEEK session. Its timer is not installed, and whether it
# should be is a decision about unattended applying rather than about mail.
#
# Reading the mailbox is neither of those things. It touches no board, needs no
# session, sends nothing, and answers a question the operator has every day
# regardless of whether the pipeline is applying to anything: has anyone replied?
# So it gets its own timer, and turning on unattended applying later does not
# change anything here beyond making the scan run twice on those mornings — which
# is wasteful and not wrong, since it regenerates the same file from the same
# mailbox.
#
# ## What it writes
#
# sync/<slug>/email-signals.json and nothing else. Not status-overrides.json:
# that is the operator's own record, a signal only ever proposes a status, and
# the confirming click happens in the dashboard. See docs/email-signals.md.

set -u

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"
}

cd /app/pipeline || exit 1

log "===== seeker email scan ====="

status=0
# Every profile, because a profile that starts applying later should not silently
# go unscanned. One with no submission ledger exits zero having done nothing,
# which is the correct outcome for somebody who has not applied to anything yet.
for slug in $(ls /app/profiles); do
  log "START $slug"
  npm run --silent email-scan -- --profile "$slug"
  rc=$?
  if [ "$rc" -eq 0 ]; then
    log "OK    $slug"
  elif [ "$rc" -eq 4 ]; then
    # Another scan holds the lock -- usually one the mail labeller started for
    # an interview that just landed. That scan is doing this one's work.
    log "SKIP  $slug: another scan is running"
  else
    # Recorded, and not fatal for the other profiles. An unreachable mailbox is a
    # delivery that has not happened yet; the signals already on disk stand.
    log "FAIL  $slug (exit $rc) - existing signals are unchanged"
    status=1
  fi
done

log "===== seeker email scan complete ====="
exit $status

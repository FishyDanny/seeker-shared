#!/bin/sh
# The daytime apply cycle: the cheap half of pi-skill-apply.sh, on its own,
# several times a day.
#
#   pi-apply-cycle.sh [slug]
#
# The morning run scores, prepares, renders and applies once, at 10:15.
# Everything it did not manage waited a day: a session that died at noon, a
# letter that arrived at two, an ad that closed at four and one that was
# still open at five. This does not score -- that needs the morning's model
# budget and is not what goes stale during a day. It checks the session and
# re-takes it by emailed code if dead, prunes closed ads, reads the mailbox,
# prepares the documents for the roles the autopilot would reach next (and
# renders their resumes), and runs the autopilot. The autopilot's lock, its daily cap (counted from the ledger,
# not the run) and its fourteen-day no-form memory are what make running it
# four times a day the same as running it once with more chances.
#
# Since 21 October 2026 the autopilot sends only documents written from the
# role's current research (pipeline/src/research/fresh.ts). The letters-only
# pass and the separate review are gone: a letter written without research is
# never sent, and the prepare step below researches, writes and reviews the
# roles just in time, inside the daily ceiling on research and writing.
#
# Nothing here decides to apply. The policy does, it is off until somebody
# agreed on the website, and every field in it can only stop an application.
#
# One profile's failure never stops another's: they belong to different
# people. Zero owned profiles is a failure, not a quiet cycle.

set -u

ONLY="${1:-}"
REPO=/home/pi/seeker
cd "$REPO" || exit 1

# The morning run (seeker-daily) scrapes, scores, reviews and applies, and can
# take over four hours. On 14 October 2026 it ran 09:16 to 13:39 beside the
# 10:19 and 13:00 runs: its review and autopilot were refused the locks they
# held, and it sent nothing itself. While it is going this run steps aside and
# says so; the morning does the same work.
#
# Judged by its container, not its unit: on 15 October 2026 systemd stopped
# seeker-daily at its limit and the container carried on scoring for hours,
# holding the model-run lock. Past seven hours it is not a run that is about to
# finish, so this run goes ahead and the locks decide, rather than every cycle
# stepping aside behind a container that may be hung.
#
# Each stand-aside, and each run that goes ahead past the bound, is appended to
# stand-asides.jsonl. A skipped cycle writes no run record and the journal
# rotates, so this is the only count of the cycles the morning run blocks: the
# "before" number of the Kubernetes design
# (a private design note). Nothing reads it
# but a person, and it can go at that design's stage 7. A log that cannot be
# written is ignored; a measurement must never stop an application run.
record_stand_aside() {
  { printf '{"at":"%s","script":"pi-apply-cycle","morning_minutes":%s,"went_ahead":%s}\n' \
      "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2"; } \
    2>/dev/null >> "${SEEKER_STAND_ASIDE_LOG:-/home/pi/seeker-data/stand-asides.jsonl}" || true
}
MORNING=$(docker ps --no-trunc --format '{{.ID}} {{.Command}}' 2>/dev/null | grep 'pi-nightly-all.sh' | head -1 | cut -d' ' -f1)
if [ -n "$MORNING" ]; then
  MORNING_T0=$(date -d "$(docker inspect -f '{{.State.StartedAt}}' "$MORNING" 2>/dev/null)" +%s 2>/dev/null || echo 0)
  MORNING_AGE=$(( ($(date +%s) - MORNING_T0) / 60 ))
  if [ "$MORNING_AGE" -lt 420 ]; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] the morning run is still going ($MORNING_AGE minutes in); this run is skipped so the two do not contend for the locks"
    record_stand_aside "$MORNING_AGE" false
    exit 0
  fi
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] the morning run's container has been up $MORNING_AGE minutes; running anyway, and the locks decide"
  record_stand_aside "$MORNING_AGE" true
fi

# The unit stops this script at two hours (TimeoutStartSec=2h); the autopilot's
# budget below is what is left of that. Taken once, for the whole script.
CYCLE_T0=$(date +%s)

say() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }

# Record this cycle as a run of its own, whatever way it ends.
#
# Until 26 September 2026 the cycle wrote nothing to run-status.json, so the
# Today strip's "last run" was the morning's whatever the afternoon did: a
# cycle that found the session dead, one that hit the lock, one whose autopilot
# crashed, and one that considered four roles and sent none all left the
# morning's sentence on the board. `--label "apply cycle"` files it under its
# own key beside the nightly's rather than over it (pipeline/src/run-report.ts),
# and the report reads the autopilot's own file for the sent count and the
# reason. A cycle that cannot record itself says so and carries on: the
# applying already happened or did not.
#
#   $1 exit status, $2 optional reason the cycle stopped early
report() {
  if [ -n "${2:-}" ]; then
    docker compose run --rm -T pipeline npm run --silent report -- --profile "$SLUG" \
      --started "$CYCLE_STARTED" --status "$1" --label "apply cycle" --aborted "$2" \
      || say "could not record this cycle for $SLUG in run-status.json"
  else
    docker compose run --rm -T pipeline npm run --silent report -- --profile "$SLUG" \
      --started "$CYCLE_STARTED" --status "$1" --label "apply cycle" \
      || say "could not record this cycle for $SLUG in run-status.json"
  fi
}

if [ -n "$ONLY" ]; then
  SLUGS="$ONLY"
else
  SLUGS=$(docker compose run --rm -T pipeline npm run --silent profiles:owned 2>/dev/null | tr -d '\r')
fi
if [ -z "$SLUGS" ]; then
  say "FAILED: no owned profiles to run. Nothing was applied for anybody."
  exit 1
fi
say "apply cycle for: $(echo $SLUGS | tr '\n' ' ')"

# Whether an autopilot run failed, for the unit's exit status. Every run of the
# outage of 30 October to 1 November 2026 exited 1 here and this script exited 0,
# so systemd called the cycle a success, and the Pi's watcher, which pushes on
# failed units, never named it. The cycle still finishes every profile. A profile
# with applying off is not a failure: the watcher pushes only on a change, so one
# unused account keeping the unit failed would hide a real failure.
CYCLE_FAILED=0

for SLUG in $SLUGS; do
  say "===== apply cycle: $SLUG ====="
  # Taken per profile, in UTC, because the report reads the autopilot files
  # written at or after it. A cycle's autopilot report is what says how many
  # were sent and why the rest were not.
  CYCLE_STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  # A closed ad is dropped before research is spent on it, and a repost is
  # found here so the morning's work-list puts it first.
  say "liveness"
  docker compose run --rm -T pipeline npm run --silent liveness -- --profile "$SLUG" || say "liveness did not finish for $SLUG; continuing with what it wrote"

  # Contacts for the roles sent in the last two days, hand-sent ones included,
  # so the note to the recruiter is on the To do page the day an application
  # goes (9 November 2026, W18). Run again after the autopilot below for what
  # this cycle sends. Deterministic, reads the ads already held, sends nothing.
  say "contacts for recent sends"
  docker compose run --rm -T pipeline npm run --silent contacts -- --profile "$SLUG" --sent-since 2 || say "contacts did not finish for $SLUG; the notes wait for the next cycle"

  # The mailbox, every cycle as well as at the timer's 07:15, 10:00, 16:00 and 17:15: a reply
  # asking for an interview or an assessment reaches the To do page within a
  # few hours. Tolerates failure; the next scan reads the same window.
  say "mailbox"
  docker compose run --rm -T pipeline npm run --silent email-scan -- --profile "$SLUG" || say "email-scan did not finish for $SLUG; the next scan will try again"
  docker compose run --rm -T pipeline npm run --silent prep-docs -- --profile "$SLUG" || say "prep-docs did not finish for $SLUG"

  # The hand-send queue (W13, 9 November 2026): the five roles he sends
  # himself, rechecked as live now and their documents prepared ahead, inside
  # the daily ceiling, so "Make my application" spends nothing more. Before the
  # session check, because a hand-over needs no SEEK session and a dead one
  # would otherwise skip it on the days it matters; before the cycle's own
  # prepare, so his five are written first. A server it cannot reach fails it
  # by name, and the cycle carries on.
  say "hand-send queue"
  docker compose run --rm -T pipeline npm run --silent hand-send-queue -- --profile "$SLUG" || say "hand-send-queue did not finish for $SLUG; the lines above say why"

  say "checking the SEEK session"
  if docker compose run --rm -T pipeline npm run --silent apply -- --profile "$SLUG" --heartbeat; then
    say "session is live"
  else
    say "session is dead; signing in again by emailed code"
    docker compose run --rm -T pipeline sh -c \
      "Xvfb :99 -screen 0 1440x1000x24 >/tmp/xvfb-cycle.log 2>&1 & sleep 3; export DISPLAY=:99; npm run --silent apply -- --profile $SLUG --seek-login --auto-code --login-timeout 5"
    say "sign-in exit $?"
    if ! docker compose run --rm -T pipeline npm run --silent apply -- --profile "$SLUG" --heartbeat; then
      say "session is still dead after sign-in; the prepare step and the autopilot are skipped for $SLUG this cycle"
      report 2 "no live SEEK session: the emailed-code sign-in did not produce one, so the autopilot was skipped this cycle"
      continue
    fi
  fi

  # Only with a live session (final review A, finding 10, 22 October 2026).
  # Prepare ran before the session was checked, so with it dead for days each
  # cycle paid to prepare roles the autopilot could not send. A session that
  # dies during the prepare step is the autopilot's to find: it exits 2.
  #
  # The documents for the roles the autopilot would reach next, written just in
  # time (score:ai --prepare, 21 October 2026): the employer researched, the
  # resume and the letter written from the role's notes, and the reviewer's
  # approval, each through its door. The roles are the ones the autopilot's own
  # local gates choose, no more than the day's cap leaves after the roles
  # already prepared and waiting, so nothing is written for a role it would not
  # send. Every research and writing call asks the daily ceiling first and the
  # first refusal stops the step, saying so. Thirty minutes at most; a role
  # begun is finished.
  say "preparing documents for the roles the autopilot would reach next"
  docker compose run --rm -T -e REVIEW_MAX_MINUTES="${REVIEW_MAX_MINUTES:-30}" pipeline npm run --silent score:ai -- --profile "$SLUG" --prepare || say "prepare did not finish for $SLUG; those roles wait for the next cycle"

  # A new or rewritten resume has no PDF, or one older than its text, and the
  # autopilot will not send one. Only the roles it could send today.
  say "rendering new resumes"
  docker compose run --rm -T pipeline npm run --silent render -- --profile "$SLUG" --stale --sendable --reviewed || say "render did not finish for $SLUG; a stale PDF is not sent"

  # A run budget, under the unit's TimeoutStartSec=2h. Without one the
  # autopilot ran until systemd killed it at 18:07 on 4 October 2026, which
  # can land mid-submission and leaves the run lock behind, so the 19:00 cycle
  # was refused and sent nothing. The sign-in lasts about an hour anyway.
  # SEEK keeps ten documents and every tailored application uploads one. The
  # ones this pipeline generated are cleared before the autopilot, or it
  # refuses every tailored resume at the cap: on 12 October 2026 four reviewed
  # roles reached SEEK's last step and were refused for want of a slot.
  # Deletes only files whose name is in resumes/ (apply/prune-documents.ts).
  say "clearing generated documents from SEEK"
  docker compose run --rm -T pipeline npm run --silent apply -- --profile "$SLUG" --prune-documents || say "prune-documents did not finish for $SLUG; the autopilot may meet the ten-document cap"

  # The autopilot gets what is left of the unit's two hours, less ten minutes
  # for the report, and an hour at most. On 13 October 2026 liveness, the
  # letters, the mailbox and the review put its start an hour in, its hour ran
  # past the limit, and systemd stopped the cycle while it was still sending:
  # the container finished on its own, but the cycle's report never ran.
  ELAPSED=$(( ($(date +%s) - CYCLE_T0) / 60 ))
  BUDGET=$(( 110 - ELAPSED ))
  if [ "$BUDGET" -gt "${AUTOPILOT_MAX_MINUTES:-60}" ]; then BUDGET="${AUTOPILOT_MAX_MINUTES:-60}"; fi
  if [ "$BUDGET" -lt 10 ]; then
    say "only $BUDGET minute(s) left of the cycle's two hours; the autopilot is skipped for $SLUG and runs next cycle"
    report 0 "the cycle's two hours ran out before the autopilot, so it was left for the next cycle"
    continue
  fi
  say "autopilot (budget $BUDGET minutes)"
  docker compose run --rm -T -e AUTOPILOT_MAX_MINUTES="$BUDGET" pipeline npm run --silent apply -- --profile "$SLUG" --autopilot
  AP=$?
  say "autopilot exit $AP"
  case "$AP" in
    0) report 0 ;;
    2)
      say "the SEEK session died between the heartbeat and the autopilot; nothing was sent"
      report 2 "the SEEK session died between the heartbeat and the autopilot, so nothing was sent this cycle"
      ;;
    3)
      say "no account owns $SLUG; nothing was sent"
      report 3 "no account owns this profile, so nothing is sent in its name"
      ;;
    4)
      say "another autopilot run holds the lock for $SLUG; this cycle sent nothing and the other one is still going"
      report 4 "another autopilot run held the lock, so this cycle sent nothing"
      ;;
    6)
      # Off for this profile, which is how an account stays until somebody agrees
      # to applying. Not a failure: see CYCLE_FAILED above.
      say "the policy sends nothing for $SLUG (off, or SEEK is not among its boards); nothing was sent"
      report 6 "the policy sends nothing for this profile, so nothing was sent"
      ;;
    *)
      say "autopilot did not succeed for $SLUG (exit $AP); see the lines above"
      # No abort reason: the autopilot's own report, if it wrote one, says what
      # stopped it, and the night summary reads that. Without one, the exit
      # code is the report.
      report "$AP"
      CYCLE_FAILED=1
      ;;
  esac
  docker compose run --rm -T pipeline npm run --silent contacts -- --profile "$SLUG" --sent-since 2 || say "contacts did not finish for $SLUG after the autopilot; the notes wait for the next cycle"
  say "===== apply cycle finished: $SLUG ====="
done

if [ "$CYCLE_FAILED" -ne 0 ]; then
  say "FAILED: an autopilot run did not succeed in this cycle; see above"
  exit 1
fi

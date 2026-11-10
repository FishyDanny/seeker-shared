#!/bin/sh
# Seeker's daily run, as it happens on seeker-host, inside the pipeline container.
#
#   docker compose run --rm pipeline sh /app/scripts/pi-daily.sh danny
#   docker compose run --rm pipeline sh /app/scripts/pi-daily.sh danny --dry-run
#
# ## Why this is not run-nightly.ps1
#
# That script is PowerShell and does two things this host cannot: it shells out to
# `claude -p` for the scoring pass, and it pushes artefacts to seeker-host — which is
# where this is already running. What is left is the deterministic pipeline, and
# it is short enough to be read in one go, which matters for something nobody
# watches.
#
# ## The scoring step degrades rather than stops
#
# There is no model on this box, so scoring is `score.ts`. CLAUDE.md is explicit
# that the two implementations are not interchangeable and that every evaluation
# records which one wrote it in `scored_by`. Nothing here hides that: a role
# scored 74 by the deterministic scorer is a calibrated guess from keyword
# coverage, and the autopilot's own floor is set knowing that. The workstation
# still re-scores with the skill when it runs, and that is the better number.
#
# ## Order matters, and the last two steps are the whole point
#
# `validate` runs BEFORE `apply --autopilot`, and non-zero from it stops the run
# outright rather than continuing. Every other step here tolerates failure,
# because a board that did not answer tonight is not a reason to skip the rest.
# A guardrail violation is different: it means non-compliant output reached the
# jobs directory, and the next step after it is the one that sends documents to
# employers.

set -u

SLUG="${1:-danny}"

# When this run began, for the report at the end. Taken once, here, because
# both report calls below read it and `set -u` is on: until 29 August 2026 it
# was never assigned, so every profile's run died at the report line with
# "RUN_STARTED: parameter not set" -- after every intake step had finished --
# and no report was written for five days. The dashboard read that as nothing
# having run, and the unit's on-failure retry re-ran all nine profiles hourly.
RUN_STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

# Whether this run has a usable SEEK session. Set to "no" below when the
# heartbeat fails and the unattended sign-in cannot produce one. It gates the
# apply steps and nothing else; see the long note at the heartbeat.
SEEK_SESSION=yes
shift 2>/dev/null || true
EXTRA="$*"


log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"
}

# Give up, and record that it gave up.
#
# Every abort used to be `log ...; exit 2`, which exits long before the
# run-report call at the end of this script. So a run that reached the SEEK
# sign-in, could not do it, and sent nothing left no trace on the dashboard at
# all - and "no completed run has ever been recorded" is what a machine that is
# switched off looks like too. The Pi aborted this way every weekday morning and
# the board said nothing about it.
#
# The reason goes into run-status.json in the words the run used, so the banner
# can say what happened rather than that nothing did.
abort() {
  reason="$1"
  shift
  log "ABORTING: $reason. Nothing was sent."
  for line in "$@"; do log "$line"; done
  REPORTED=yes
  cd /app/pipeline 2>/dev/null && npm run --silent report -- --profile "$SLUG"     --started "$RUN_STARTED" --status 2 --aborted "$reason" || true
  exit 2
}

# Whatever way this script ends, a report is written. Until 24 September 2026 a
# validate failure (`exit 1` below) and any unexpected exit left no report, so
# yesterday's stayed on the dashboard and the night looked like it had not
# happened at all. A report saying "ran, exit 1, failed at validate" is the
# useful thing.
REPORTED=no
on_exit() {
  status=$?
  [ "$REPORTED" = "yes" ] && return
  REPORTED=yes
  cd /app/pipeline 2>/dev/null && npm run --silent report -- --profile "$SLUG" \
    --started "$RUN_STARTED" --status "$status" || true
  rm -rf "$STEP_LOG_DIR" 2>/dev/null || true
}
trap on_exit EXIT

# Where each step's output is captured for the step record. Same run log,
# plus a per-step copy the record reads for the first error line and the skip
# check, then removes.
STEP_LOG_DIR="${TMPDIR:-/tmp}/seeker-steps-$$"
mkdir -p "$STEP_LOG_DIR"

# One line per step into sync/<slug>/run-steps.jsonl (pipeline/src/run-steps.ts).
# The report at the end derives every count from these lines. A step that
# produced nothing with work pending is recorded as FAIL even on exit 0, and a
# step whose output says it skipped is recorded as SKIPPED, never OK -- both are
# shapes that read as success on 23 September 2026 and were not.
record() {
  # $1 name, $2 status, $3 log file, $4 optional "--expect kind"
  # shellcheck disable=SC2086
  npm run --silent step-record -- --profile "$SLUG" --name "$1" --status "$2" \
    --started "$RUN_STARTED" --log "$3" $4 || true
}

step() {
  name="$1"
  shift
  expect=""
  case "$name" in
    score) expect="--expect jobs" ;;
    cover-letters) expect="--expect letters" ;;
  esac
  log "START $name"
  step_log="$STEP_LOG_DIR/$(echo "$name" | tr ':/' '__').log"
  # The command's status, not tee's: dash has no pipefail, so the producer
  # writes its own exit code to a file before the pipe closes.
  { "$@" 2>&1; echo $? > "$step_log.status"; } | tee "$step_log"
  status=$(cat "$step_log.status" 2>/dev/null || echo 1)
  rm -f "$step_log.status"
  record "$name" "$status" "$step_log" "$expect"
  if [ "$status" -eq 0 ]; then
    log "OK    $name"
    return 0
  fi
  log "FAIL  $name (exit $status)"
  return "$status"
}

cd /app/pipeline || exit 1

log "===== seeker daily: profile $SLUG ====="

# The baseline line: the directory as it is before the first step, so the
# first step's "produced" is measured against it rather than against itself.
record run 0 /dev/null ""

# Run BEFORE anything else, and AFTER the helpers above are defined.
#
# That second half is not a formatting preference. This block used to sit near
# the top of the file, above `log` and `step`, and dash resolves a function name
# at the moment the line runs -- so every night it printed
# `pi-daily.sh: 60: step: not found`, the `|| true` swallowed it, and the backup
# never happened. Not once. There was no backup anywhere on the host when this
# was found, which is the whole shape this repository keeps arguing about: the
# failure was loud in the log and invisible in its effect, and what it silently
# was not protecting is the submission ledger -- the one file here that cannot
# be regenerated and whose loss means applying to those employers again.
#
# First rather than last, deliberately: the point is to have yesterday's copy if
# tonight's run corrupts something, and a backup taken after the damage is a
# backup of the damage.
#
# Tolerates failure. A missed backup is not a reason to skip a night's work, and
# the run report at the end records the run either way.
# The backup is taken once per night by pi-nightly-all.sh, before the first
# profile, rather than once per profile here: every archive held every
# profile, so nine profiles meant nine copies of everybody, every night.


# 0. Read the mailbox, before anything else and before the heartbeat.
#
#    Writes sync/<slug>/email-signals.json and NOTHING else — in particular it
#    does not touch status-overrides.json, which is the operator's own record.
#    Each signal carries the sentence it rests on and a proposed status, and the
#    dashboard's Auto-applied tab is where a person confirms one.
#
#    First, and that position is the whole point rather than a tidiness
#    preference. The heartbeat below aborts the entire run when the SEEK session
#    has expired, which is right for everything that follows: without a session
#    there is nothing to scrape and nothing to apply to. But reading the mailbox
#    has nothing to do with SEEK. Placed after the heartbeat — where it was first
#    written — an expired cookie would also stop the operator finding out that
#    three employers had replied, and the two failures have nothing in common.
#    A dry run on the Pi hit exactly that: `ABORTING: no live SEEK session`, and
#    the scan never ran.
#
#    This could not run here at all until 10 August 2026, because the Himalaya
#    CLI was not in the image. It is now, pinned and checksummed, with the config
#    and app passwords mounted read-only from the host.
#
#    Tolerates failure: an unreachable mailbox or a rate-limited API is a
#    delivery that has not happened yet, not a reason to skip the rest.
step "email-scan" npm run --silent email-scan -- --profile "$SLUG" || true

# What Glassdoor's job alerts print about employers: the star rating beside each
# name and the pay on each listing (employer-ratings.ts, step 9e, added 20
# October 2026). Reads only the alerts it has not read before. Shown on a role's
# page and nowhere else; nothing scores or writes from it. Tolerates failure: a
# role page without a rating is what every page looked like before.
step "employer-ratings" npx --no-install tsx src/employer-ratings.ts --profile "$SLUG" || true

# What employers did with past applications, as lessons the scorer reads below
# (outcome-lessons.ts). After the mailbox, because the replies are its evidence;
# before scoring, because that is where they are used. Tolerates failure: with
# no lessons the scorer scores exactly as it did before they existed.
step "outcome-lessons" npm run --silent outcome-lessons -- --profile "$SLUG" || true

# A next-steps document for each reply asking for an interview, an assessment
# or an offer (prep-docs.ts, added 12 October 2026). Quotes the email and the
# record; composes nothing. Shown on the To do page.
step "prep-docs" npm run --silent prep-docs -- --profile "$SLUG" || true

# Replies by channel and by kind of role, last 7 and 30 days, written to
# reports/channel-<date>.md (channel-report.ts, added 16 October 2026). Reads
# only; changes no policy and no status. Tolerates failure: it is a report.
step "channel-report" npx --no-install tsx src/channel-report.ts --profile "$SLUG" || true

# Step 9f. The follow-ups a person could send, drafted from the replies and
# the ledger into sync/<slug>/followups.md, and never sent (followups.ts).
# After the mailbox, because the replies are the channel; before anything
# that applies, because the list is for the person and not for the run. On
# 8 October 2026 the mailbox held seven interview and five assessment replies
# that nothing had listed with a draft. Skips, and says so, without a mailbox.
step "followups" npm run --silent followups -- --profile "$SLUG" || true

# W18 part 3. The employers worth a speculative letter (speculative-targets.ts,
# 9 November 2026): in-field employers on the board in the last 90 days and
# those employers.json and programmes.json list, a hiring address each
# published on its own site (robots.txt first, the guarded fetch, at most 20
# sites a run and each once in 30 days), and a letter built from USER.md's
# lines and the employer's verified words. Writes only
# sync/<slug>/speculative-targets.json; sends nothing. Weekly: on the other six
# mornings it prints "skipped:" and the step record says SKIPPED.
step "speculative-targets" npm run --silent speculative-targets -- --profile "$SLUG" || true

# The session is checked next and its failure is fatal. Every later step would
# still run without it, produce nothing, and exit zero — which is precisely the
# quiet failure this whole design is trying not to have.
#
# ## Why a failed heartbeat now tries to sign in rather than giving up
#
# It used to abort here and tell the operator to go and find a screen. That is
# what this unit did every single morning: SEEK's access token lives one hour, so
# a session created by hand the previous evening is always dead by 09:15, and the
# run failed in seconds with `exit 2` and no retry. The whole daily pipeline had
# never completed on this host.
#
# `--auto-code` closes it. SEEK's candidate login is passwordless, so the sign-in
# types the address recorded in USER.md and reads the six-digit code out of the
# same mailbox `email-scan` above already reads. Nothing here holds a password,
# because SEEK's login has none.
#
# **This is the point at which the Pi renews a live credential unattended**, and
# it is a deliberate change of posture rather than a convenience — recorded in
# `pipeline/src/apply/seek-otp.ts`. It is tried only after the heartbeat has
# failed, so a session that is still good is never replaced and no code email is
# sent for nothing.
#
# The sign-in drives a real browser, so it needs a screen: Xvfb, the same virtual
# display `seek-login-pi.sh` uses. No VNC here — nobody is watching, and there is
# nothing to watch.
if ! step "heartbeat" npm run --silent apply -- --profile "$SLUG" --heartbeat; then
  # The emailed-code sign-in needs an address to read the code from. A profile
  # whose USER.md still says "- Email: [EMAIL]" has none, and until 29 August
  # 2026 every such profile started a browser, failed a second later, and
  # printed a red FAIL line for it on every pass. Say so and move on instead.
  if grep -qE '^- Email:[[:space:]]*\[' "/app/profiles/$SLUG/USER.md" 2>/dev/null; then
    log "no live SEEK session, and no address on file to read a sign-in code from; skipping the emailed-code sign-in"
    SEEK_SESSION=no
  else
  log "no live SEEK session; attempting the emailed-code sign-in"

  Xvfb :99 -screen 0 1440x1000x24 >/tmp/xvfb-daily.log 2>&1 &
  XVFB_PID=$!
  # Chromium fails immediately and unhelpfully against a display that is not up
  # yet, exactly as seek-login-pi.sh records.
  sleep 2

  # Exported rather than prefixed onto the call. `VAR=value some_function` is not
  # portable in POSIX sh — the assignment can persist past the call or not reach
  # it at all, depending on the shell — and this runs under dash in the image.
  export DISPLAY=:99
  step "seek-login:auto" \
    npm run --silent apply -- --profile "$SLUG" --seek-login --auto-code --login-timeout 5
  LOGIN_STATUS=$?
  unset DISPLAY
  kill "$XVFB_PID" 2>/dev/null || true

  if [ "$LOGIN_STATUS" -ne 0 ]; then
    SEEK_SESSION=no
    log "NO SEEK SESSION: the emailed-code sign-in did not produce one."
  else
    # Re-checked rather than assumed. A saved file is not evidence of a usable
    # session - that mistake is the reason seek-session.ts has been rewritten twice.
    if ! step "heartbeat:retry" npm run --silent apply -- --profile "$SLUG" --heartbeat; then
      SEEK_SESSION=no
      log "NO SEEK SESSION: signed in, but the session still does not read as live."
    fi
  fi
  fi
fi

# ## Why a missing session no longer aborts the run
#
# It did until 23 August 2026, and that was wrong in a way that only became
# visible once somebody other than the operator had a profile on this disk.
#
# The abort sat above the intake steps, so a profile with no SEEK session
# scraped NOTHING - not SEEK, not Jora, not Workforce, not the employer boards -
# scored nothing, rendered nothing, and exited 2. And the session is not what
# any of those need: `openSignedInContext` has exactly three callers, all of
# them in the apply path (`apply.ts`, `apply/autopilot.ts`, `apply/seek-session.ts`).
# `scrape.ts` and `jora.ts` drive a plain browser; `workforce.ts` and
# `employers.ts` never open one at all.
#
# So a whole night's intake was being thrown away for a credential only the last
# step uses. For the operator that was survivable, because the session usually
# renews. For a friend who signs up and never signs in to SEEK it means an empty
# board forever - and an empty board is indistinguishable from a quiet fortnight
# in their field, which is the exact failure this repository is written against.
#
# The steps that genuinely need it are skipped by name below, and the run says
# out loud which ones and why.
if [ "$SEEK_SESSION" = "no" ]; then
  log "continuing WITHOUT a SEEK session."
  log "  will still run: scrape:seek, scrape:jora, scrape:workforce, scrape:employers,"
  log "                  workable, prefilter, dedupe, liveness, score, render, validate"
  log "  will be skipped: prune-documents, autopilot - the only steps that need a"
  log "                   signed-in SEEK session. applyability does not; it reads"
  log "                   SEEK unauthenticated and runs either way."
fi

# 1. Intake. Each is deterministic and each no-ops when disabled for this profile.
step "scrape:seek"      npm run --silent scrape -- --profile "$SLUG"     || true
step "scrape:jora"      npm run --silent jora -- --profile "$SLUG"       || true
step "scrape:workforce" npm run --silent workforce -- --profile "$SLUG"  || true
step "scrape:employers" npm run --silent employers -- --profile "$SLUG"  || true
# Step 1e. Writes nothing: it names employers to reach through their own board
# and the report goes into the log and the digest. It needs the mailbox and
# says so when there is none.
step "alerts"           npm run --silent alerts -- --profile "$SLUG"     || true

# 2. Pre-filter and mark duplicates.
# 1f. Workable's own board, over its JSON endpoint. ats-api tier, no browser.
#     Off unless the profile's search.json enables it, so this is a no-op for a
#     profile that has not asked for it.
step "workable"  npm run --silent workable  -- --profile "$SLUG" || true
# 1g. Venture funds' portfolio boards (Blackbird, Airtree). The board supplies
#     the link and the employer's own ATS supplies the ad. Off unless the
#     profile's search.json enables vcBoards.
step "scrape:vc-boards" npm run --silent vc-boards -- --profile "$SLUG" || true
# 1h. UNSW Connect, the university's careers portal. Reads the listings the
#     server renders into /careers (robots.txt disallows its /api/). Off unless
#     the profile's search.json enables unswConnect.
step "scrape:unsw-connect" npm run --silent unsw-connect -- --profile "$SLUG" || true
# 1i. Employment Hero's job pages, from its sitemap (its search API is
#     robots-disallowed). Ten seconds a page, so a capped number per night, with
#     a cache so no page is read twice. Off unless search.json enables it.
step "scrape:employment-hero" npm run --silent employment-hero -- --profile "$SLUG" || true
# 1j. The job list on UNSW's employability site. A list of links, not ads:
#     each ad is read from the employer's own ATS or JobPosting, and the rest
#     are named for him to paste. Off unless search.json enables it.
step "scrape:unsw-employability" npm run --silent unsw-employability -- --profile "$SLUG" || true
# 1k. The graduate programmes listed in profiles/<slug>/programmes.json: each
#     page read at most once a Sydney day, open or closed only from what it
#     says, into sync/<slug>/programme-watch.json for To do and the evening
#     email. Writes no ad. A profile with no programmes.json is a skip.
step "programme-watch" npm run --silent programme-watch -- --profile "$SLUG" || true

step "prefilter" npm run --silent prefilter -- --profile "$SLUG" || true
step "dedupe"    npm run --silent dedupe -- --profile "$SLUG"    || true

# 2c. Check the queued ads are still on offer.
#
#     A scrape succeeding proves the ad page exists, not that the vacancy does —
#     SEEK keeps the URL and swaps the body for "This job is no longer
#     advertised". The scoring step reads this report to decide what is worth
#     tailoring for, so a closed ad stops costing a bespoke resume and letter.
#
#     Worth being precise about what this does NOT do: it walks the pre-filter
#     queue, and a scored role has already left that queue, so it is not what
#     stops the autopilot spending a form read on a closed ad. `plan.ts` does
#     that, by refusing to build a plan from a read with no answerable control.
#     The two cover different halves of the same problem.
step "liveness" npm run --silent liveness -- --profile "$SLUG" || true

# 2d. A closed ad re-advertised word for word gets the documents already
#     written for it, before scoring spends a model call reaching the same
#     judgement. After liveness, because "closed" is the premise.
step "carry-reposts" npm run --silent carry-reposts -- --profile "$SLUG" || true

# 2d. Record which SEEK ads can be applied to on SEEK at all.
#
#     The autopilot reads this before it opens a browser, and 281 of the 620 ads
#     last swept hand off to the employer's own system. Skipping those costs
#     nothing; reading their form costs one of the fifteen form reads a run gets,
#     to learn something already on disk.
#
#     It has to run here rather than once, because the file only covers the ads
#     that were in the queue when it last ran. Between 6 and 20 August it did not
#     run at all and coverage fell to 620 of 1340 evaluations -- the remaining 720
#     fell through to the old behaviour, which is exactly the shape of decay that
#     makes a fix look like it is still working while it stops applying to most
#     of the queue.
# Runs with or without a session: applyability.ts is an unauthenticated read
# of the ad page. It was gated on the session ("it reads SEEK as you") and that
# was never true.
  step "applyability" npm run --silent applyability -- --profile "$SLUG" || true

# 3. Score. Deterministic here; see the header.
step "score" npm run --silent score -- --profile "$SLUG" || true

# 3b. Documents for the roles the autopilot would reach first, written just in
#     time (score:ai --prepare, 21 October 2026): the employer researched, the
#     resume and the letter written from the role's notes, then reviewed,
#     inside the daily ceiling on research and writing. The autopilot sends
#     only documents written this way. Three at most: a prepared role takes
#     about five minutes (a search, the verifying fetches, two writes, up to
#     three review rounds), this run already reaches its four-hour limit, and
#     the four daytime cycles prepare the rest. Before render, so a new resume
#     gets its PDF.
step "prepare" npm run --silent score:ai -- --profile "$SLUG" --prepare --limit 3 || true

# 4. Render. Resume PDFs only — cover letters need pdflatex, which is not in this
#    image, and SEEK takes a letter as typed text rather than an attachment.
step "render" npm run --silent render -- --profile "$SLUG" || true

# 5. Guardrails. The one failure that stops everything.
if ! step "validate" npm run --silent validate -- --profile "$SLUG"; then
  log "GUARDRAIL VIOLATION on $SLUG. Nothing will be applied for until this is fixed."
  exit 1
fi

step "audit" npm run --silent audit -- --profile "$SLUG" || true

# 5a. Read the employer forms of what scored well, so the hand-over list has
#     something in it. Greenhouse and Lever only, no SEEK session needed, and
#     nothing is sent: these are roles a person finishes in their own browser.
#     After validate, so a night with a guardrail violation hands nothing over.
step "plan:employers" npm run --silent apply -- --profile "$SLUG" --all --employer-only --limit 40 || true

# 5b. Clear the resumes this pipeline uploaded to SEEK yesterday.
#
#     SEEK saves at most ten documents and every tailored application adds one, so
#     without this the account fills within a fortnight and each further
#     application silently fails to attach its own resume. The driver can already
#     delete one document to make room, but only what the submission ledger proves
#     it generated *and* sent, and that ledger is mostly imported rows carrying no
#     filename — so in practice it could free almost nothing.
#
#     **It deletes only files that exist in sync/<slug>/resumes/.** Anything the
#     operator uploaded by hand is invisible to it, which is what makes this safe
#     to run unattended: the operator's own hand-uploaded resume is
#     SEEK's default and is not in that directory, so nothing here can reach it.
#
#     Tolerates failure. A prune that could not run costs a throttled batch — the
#     autopilot still applies until the cap bites — and is never a reason to skip
#     the applications.
#
#     It runs before the autopilot rather than after, so the room is free at the
#     moment it is needed. Running it afterwards would delete the documents
#     attached to applications sent minutes earlier, which is harmless to those
#     applications but leaves the cap full for a whole day.
if [ "$SEEK_SESSION" = "yes" ]; then
  step "prune-documents" npm run --silent apply -- --profile "$SLUG" --prune-documents || true
else
  log "SKIP prune-documents - nothing was uploaded to SEEK without a session."
fi

# 6. Apply. The autopilot builds its own plans for the roles it is going to send,
#    so no separate planning sweep runs here: planning a SEEK role costs a walk
#    through somebody's apply wizard, and doing forty of those to send five is the
#    footprint this design is trying not to leave.
# The session was checked at the start of the run and the token lives about
# an hour, so it is checked again here, right before the one step that needs
# it, and re-taken without a person if it died in between. A session that
# expired mid-run used to reach the autopilot, which exited 2 with a message
# read in the same glance as "nothing eligible".
if [ "$SEEK_SESSION" = "yes" ]; then
  if ! step "heartbeat:pre-apply" npm run --silent apply -- --profile "$SLUG" --heartbeat; then
    log "session died during the run; signing in again without a person"
    # The same screen the first sign-in uses: the login drives a headed browser.
    if step "seek-login:pre-apply" sh -c "Xvfb :98 -screen 0 1440x1000x24 >/tmp/xvfb-preapply.log 2>&1 & sleep 3; export DISPLAY=:98; npm run --silent apply -- --profile \"$SLUG\" --seek-login --auto-code --login-timeout 5"; then
      log "signed in again"
    else
      SEEK_SESSION=no
      log "could not sign in again; the autopilot is skipped for this run"
    fi
  fi
fi

if [ "$SEEK_SESSION" = "yes" ]; then
  log "START autopilot"
  autopilot_log="$STEP_LOG_DIR/autopilot.log"
  # shellcheck disable=SC2086
  # A run budget under the unit's timeout; see pi-apply-cycle.sh.
  { AUTOPILOT_MAX_MINUTES="${AUTOPILOT_MAX_MINUTES:-60}" npm run --silent apply -- --profile "$SLUG" --autopilot $EXTRA 2>&1; echo $? > "$autopilot_log.status"; } | tee "$autopilot_log"
  STATUS=$(cat "$autopilot_log.status" 2>/dev/null || echo 1)
  record autopilot "$STATUS" "$autopilot_log" ""
  log "autopilot exited $STATUS"
else
  # Exit 0, deliberately. Everything this run was able to do, it did: the boards
  # were swept, the queue was scored, the documents were rendered and validate
  # passed. Reporting that as a failed run would put a red mark against a night
  # that worked, and would train whoever reads these reports to ignore them.
  #
  # It is said out loud in the report rather than left as an absence, for the
  # reason every count in this pipeline is printed including the zeroes: "sent
  # nothing because there is no session" and "sent nothing because nothing
  # cleared the bar" are different nights.
  STATUS=0
  log "SKIP autopilot - no SEEK session, so nothing can be sent. Everything else ran."
fi

# 6b. Contacts for what was just sent (9 November 2026, W18). The note to the
#     recruiter on the To do page is drafted from what the ad printed, and
#     contacts were read only when somebody pressed the button on a role's
#     page. Deterministic: the ad's own addresses, numbers and named people,
#     no model. Only roles sent in the last two days without a report since.
#     Nothing is sent: Seeker drafts, and the person sends.
step "contacts:sent" npm run --silent contacts -- --profile "$SLUG" --sent-since 2 || true

# 7. Say that this happened.
#
#    Without it, a host that has silently stopped is indistinguishable from a
#    quiet job market: no new matches, no new signals, nothing sent — all of
#    which are ordinary outcomes. On 19 August 2026 the Pi had been unreachable
#    for an unknown length of time and it was noticed by hand.
#
#    Runs even when the autopilot failed, and records the status. A report saying
#    "ran, exit 1" is the useful thing; a missing report because the run failed
#    would mean the two most important states — broken and never started — look
#    the same again.
#
#    Counts are what the log already knows. They are for a person deciding
#    whether the run did anything, not for anything to act on.
REPORTED=yes
npm run --silent report -- --profile "$SLUG" \
  --started "$RUN_STARTED" --status "$STATUS" || true
rm -rf "$STEP_LOG_DIR" 2>/dev/null || true

log "===== seeker daily complete ====="
exit $STATUS

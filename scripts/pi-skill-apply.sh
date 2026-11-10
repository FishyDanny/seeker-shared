#!/bin/sh
# Skill-score the ads that could actually be applied to, then apply.
#
# Runs on the Pi HOST, not inside a container, because the thing it needs — a
# signed-in Claude Code — lives on the host. `pi-daily.sh` cannot do this: it
# runs inside the pipeline image, which has no claude and no credential.
#
# ## Why this exists at all
#
# The nightly's scoring step is `score.ts`, the deterministic one, because there
# was no model on this host. The autopilot's `requireScoredBy` is `["skill"]` and
# will not act on a deterministic number — deliberately, and CLAUDE.md records
# the measurement behind it: 64 deterministic 70+ ads re-scored with the skill
# left 11. So every night the Pi scored a queue it could never apply from, and
# the run reported "0 sent" with a full board, which is the exact shape of
# failure this repository is written against.
#
# The workstation was meant to close that gap by re-scoring with the skill and
# pushing. That works only on the mornings somebody's laptop is awake.
#
# ## What it scores, and what it does not
#
# Only ads that are **quick-apply on SEEK** and **not already skill-scored** and
# **not already in the submission ledger**. That is the set an application could
# come from; scoring anything else is judgement spent on a role nothing can send.
# `applyability.json` is the authority on quick-apply and the nightly refreshes
# it, so this reads it rather than probing SEEK again.
#
# It changes no policy and authorises nothing. The standing policy still decides
# whether anything is sent, it is still off until somebody types the phrase on
# the website, and every field in it can still only stop an application.
#
# ## Whose profiles
#
# Only a profile an account owns AND config/seeker.json lists in
# `claudeCliProfiles` (23 October 2026): the workers are `claude -p` on Danny's
# subscription, which is his alone. A slug given here narrows to that one
# profile; it never reaches one the list leaves out.
#
#   sh scripts/pi-skill-apply.sh [slug] [--no-apply]
set -u

NO_APPLY=""
ONLY=""
for arg in "$@"; do
  [ "$arg" = "--no-apply" ] && NO_APPLY=1
  case "$arg" in --*) ;; *) ONLY="$arg" ;; esac
done

REPO=/home/pi/seeker
WORKERS=4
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
# stand-asides.jsonl, exactly as pi-apply-cycle.sh does and for the same reason:
# it is the Kubernetes design's count of the cycles the morning run blocks.
# Nothing reads it but a person; a log that cannot be written is ignored.
record_stand_aside() {
  { printf '{"at":"%s","script":"pi-skill-apply","morning_minutes":%s,"went_ahead":%s}\n' \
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

# The profiles config/seeker.json lists in `claudeCliProfiles`, one a line, by
# the rule coerceClaudeCliProfiles in pipeline/src/config.ts applies: a list
# of names, each trimmed, with blanks and anything not a name dropped. Absent
# or not a list: nobody, and it returns 0. A file that is missing, cannot be
# read, will not parse or is not an object returns non-zero: that is a fault to
# say, never the setting for nobody (fix round 1, M1, 24 October 2026).
claude_cli_profiles() {
  python3 - "$1" 2>/dev/null <<'PY'
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as f:
        config = json.load(f)
except Exception:
    sys.exit(3)
if not isinstance(config, dict):
    sys.exit(3)
names = config.get("claudeCliProfiles")
if isinstance(names, list):
    for name in names:
        if isinstance(name, str) and name.strip() != "":
            print(name.strip())
PY
}

# The profiles in both lists: owned (the first argument) and on
# claudeCliProfiles (the second), one a line each, matched whole. A slug named
# on the command line (the third) narrows that to itself, and never widens it.
both_owned_and_listed() {
  for s in $1; do
    printf '%s\n' "$2" | grep -qxF -- "$s" || continue
    [ -n "$3" ] && [ "$s" != "$3" ] && continue
    echo "$s"
  done
}

# Only profiles on claudeCliProfiles (23 October 2026). Every worker below is
# `claude -p` on Danny's subscription, and Anthropic's terms forbid routing a
# Max plan's requests on behalf of other users, so a profile must be owned AND
# listed. Read first, so a host that runs nobody starts no container. An empty
# list is the setting for nobody, not a fault: one line and exit 0. A file that
# cannot be read is a fault, and fails: whom it lists is then unknown, and a
# trailing comma must not read as the setting for nobody.
LISTED=$(claude_cli_profiles "$REPO/config/seeker.json") || {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] FAILED: config/seeker.json could not be read (missing, unreadable, or not a JSON object), so who claudeCliProfiles lists is unknown. Nothing was scored or applied."
  exit 1
}
if [ -z "$LISTED" ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] no profile is on claudeCliProfiles in config/seeker.json, so this runs for none: its workers score on Danny's Claude subscription, which is Danny's alone"
  exit 0
fi

# Every profile an account owns, not one slug written into a unit file. The
# same rule pi-nightly-all.sh applies, through the same reader. A list naming
# nobody that is owned is a typo or a missing account, and fails below,
# because a morning that scores nothing must not read as a quiet one.
OWNED=$(docker compose run --rm -T pipeline npm run --silent profiles:owned 2>/dev/null | tr -d '\r')
if [ -z "$OWNED" ]; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] FAILED: no owned profiles to run. Nothing was scored or applied."
  exit 1
fi
SLUGS=$(both_owned_and_listed "$OWNED" "$LISTED" "$ONLY")
if [ -z "$SLUGS" ]; then
  if [ -n "$ONLY" ]; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] FAILED: $ONLY is not both owned and on claudeCliProfiles ($(echo $LISTED)). Nothing was scored or applied."
  else
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] FAILED: claudeCliProfiles lists $(echo $LISTED), and no account owns any of them. Nothing was scored or applied."
  fi
  exit 1
fi
echo "[$(date '+%Y-%m-%d %H:%M:%S')] profiles: $(echo $SLUGS | tr '\n' ' ')"

for SLUG in $SLUGS; do
DATA=/home/pi/seeker-data/sync/$SLUG
B=$DATA/_batches
LOG=$DATA/skill-apply.log
CLAUDE_FAILED=""
mkdir -p "$B"

say() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" | tee -a "$LOG"; }

say "===== skill-apply: $SLUG ====="

# The whole point of this script is the model, so its absence is fatal rather
# than something to carry on past. Under systemd the PATH is not danny's login
# PATH and Claude Code installs to ~/.local/bin, so "not found" is the likely
# failure and it would otherwise look exactly like a morning when nothing
# cleared the bar: zero scored, zero applied, exit 0.
if ! command -v claude >/dev/null 2>&1; then
  say "FATAL: claude is not on PATH ($PATH). Nothing was scored and nothing was applied."
  exit 1
fi

# --- 1. what is worth scoring ------------------------------------------------
python3 - "$SLUG" > "$B/skill-todo.json" 2>>"$LOG" <<'PY'
import json, sys, os, glob
slug = sys.argv[1]
D = f"/home/pi/seeker-data/sync/{slug}"
try:
    a = json.load(open(f"{D}/applyability.json"))
    qa = [v["id"] for v in a["verdicts"] if v.get("quick_apply")]
except Exception:
    qa = []
# Closed ads are not scored: liveness marks them, and a closed ad still reports
# quick-apply. Six of ten tailored documents were once written for closed ads.
dead = set()
try:
    lv = json.load(open(f"{D}/liveness.json"))
    dead = {v["id"] for v in lv.get("verdicts", []) if v.get("live") is False}
except Exception:
    pass
qa = [i for i in qa if i not in dead]
seen = set()
try:
    led = json.load(open(f"{D}/submission-ledger.json"))
    ents = led.get("entries", led if isinstance(led, list) else [])
    seen = {(str(e.get("company","")).lower().strip(), str(e.get("title","")).lower().strip()) for e in ents}
except Exception:
    pass
todo = []
for i in qa:
    p = f"{D}/jobs/{i}.json"
    if not os.path.exists(p):
        todo.append(i)
        continue
    try:
        d = json.load(open(p))
    except Exception:
        continue
    # Only an estimate is re-scored: score.ts's deterministic-* or no scored_by
    # at all. A number from the api-key or the router is a real score the
    # policy already accepts; asking the skill for a second one would be
    # re-scoring an ad with a different instrument (pipeline/src/scoring/instrument.ts).
    sb = str(d.get("scored_by") or "")
    if (sb != "" and not sb.startswith("deterministic")) or d.get("restricted"):
        continue
    if (str(d.get("company","")).lower().strip(), str(d.get("job_title","")).lower().strip()) in seen:
        continue
    todo.append(i)
# Newest first. The list is uncapped for claude but the score:ai fallback
# below takes the first sixty, and applyability.json's order is the order the
# ads were checked in, not the order they were posted. Sorted by scrape time
# so a fresh ad is scored on its first morning rather than after it has aged
# past the policy's window.
def scraped(i):
    try:
        return str(json.load(open(f"{D}/raw/{i}.json")).get("scraped_at", ""))
    except Exception:
        return ""
todo.sort(key=scraped, reverse=True)
json.dump(todo, sys.stdout)
PY

# Only what the work list would score. The todo above knows quick-apply and
# estimates; it does not know that dedupe makes a fresh listing the primary of a
# role already scored under an older one, so it handed that listing to a model
# as new -- 205 of the 359 roles scored twice between 28 September and
# 3 October 2026. `--model-scorer` is the list ai-score.ts itself scores,
# within the policy's ad-age window. If it cannot be read the todo stands and
# the log says the check was not made, because a morning that scores nothing is
# worse than one that scores a role twice.
if docker compose run --rm -T pipeline npm run --silent work-list -- --profile "$SLUG" --model-scorer > "$B/work-list.txt" 2>>"$LOG"; then
  python3 - "$B" >>"$LOG" 2>&1 <<'PY'
import json, sys
B = sys.argv[1]
todo = json.load(open(f"{B}/skill-todo.json"))
listed = {line.strip() for line in open(f"{B}/work-list.txt") if line.strip()}
kept = [i for i in todo if i in listed]
json.dump(kept, open(f"{B}/skill-todo.json", "w"))
print(f"[skill-apply] {len(todo) - len(kept)} of {len(todo)} todo id(s) not on the work list (already scored under another listing, closed, outside the ad-age window, or the operator's)")
PY
else
  say "WARNING: work-list failed, so the todo was not checked against roles already scored under another listing"
fi

COUNT=$(python3 -c "import json;print(len(json.load(open('$B/skill-todo.json'))))" 2>/dev/null || echo 0)
say "quick-apply ads needing a skill score: $COUNT"

# --- 2. score them -----------------------------------------------------------
# Zero is not a failure: it means every applyable ad already carries a judgement.
if [ "$COUNT" -gt 0 ]; then
  python3 - "$SLUG" "$WORKERS" >>"$LOG" 2>&1 <<'PY'
import json, sys
slug, workers = sys.argv[1], int(sys.argv[2])
B = f"/home/pi/seeker-data/sync/{slug}/_batches"
todo = json.load(open(f"{B}/skill-todo.json"))
for n in range(workers):
    json.dump(todo[n::workers], open(f"{B}/sa-{n}.json", "w"))
PY

  i=0
  while [ "$i" -lt "$WORKERS" ]; do
    cat > "$B/sa-prompt-$i.txt" <<PROMPT
Run the seek-intelligence skill for the "$SLUG" profile over a specific list of ads.

Read sync/$SLUG/_batches/sa-$i.json. It is a JSON array of ad ids. Evaluate every id in it and nothing else; do not walk queue.json. Some already carry a deterministic evaluation — the operator is asking for the skill's judgement on those, so the "skip anything already scored" rule does not apply. Do not read the existing score first and do not let it anchor you.

Score each ad on its merits, honestly and in both directions. Do not aim low and do not aim high.

Land results in sub-batches of about ten as you go, so an interruption does not lose the work. Set "scored_by": "skill" on every job object. The pipeline's node_modules exist only inside the Docker image here, so land through Docker from /home/pi/seeker:

  docker compose run --rm -T pipeline npm run --silent write-evaluations -- --profile $SLUG /app/sync/$SLUG/_batches/sa-out-$i-1.json

Read profiles/$SLUG/USER.md once. Obey every guardrail in CLAUDE.md. Write a tailored resume body only at 60 or above; omit "resume" below it. Never invent a metric, a company, a date or a channel.
PROMPT
    setsid nohup sh -c "cd $REPO && claude -p \"\$(cat $B/sa-prompt-$i.txt)\" --model sonnet --permission-mode acceptEdits --add-dir /home/pi/seeker-data > $B/sa-worker-$i.log 2>&1; echo DONE_\$? >> $B/sa-worker-$i.log" </dev/null >/dev/null 2>&1 &
    i=$((i + 1))
    sleep 2
  done

  say "$WORKERS scoring worker(s) started; waiting"
  # Wait on the workers this run started, by their own DONE_ lines, rather than
  # on `pgrep claude` -- which matched any claude process on the box and held
  # the morning open for up to two hours behind somebody's interactive session.
  waited=0
  while [ "$waited" -lt 7200 ]; do
    done_count=$(grep -l "^DONE_" "$B"/sa-worker-*.log 2>/dev/null | wc -l)
    [ "$done_count" -ge "$WORKERS" ] && break
    sleep 30
    waited=$((waited + 30))
  done
  say "scoring finished after ${waited}s ($done_count of $WORKERS workers reported)"

  # Reported is not succeeded. On 25 September 2026 every worker wrote
  # "Failed to authenticate: OAuth session expired" and DONE_1 inside a
  # second, this line read "finished after 0s (4 of 4 workers reported)", and
  # the morning went on to apply with nothing scored. A worker that did not
  # exit 0 is a failure, said with its own last line; and this host has a
  # second route, so the todo list is scored through score:ai -- the api-key
  # or the built-in router, recorded in scored_by, accepted by the policy --
  # rather than by nobody.
  ok_count=$(grep -l "^DONE_0$" "$B"/sa-worker-*.log 2>/dev/null | wc -l)
  if [ "$ok_count" -lt "$WORKERS" ]; then
    CLAUDE_FAILED=1
    for wl in "$B"/sa-worker-*.log; do
      grep -q "^DONE_0$" "$wl" && continue
      say "FAILED: claude worker $(basename "$wl") did not succeed: $(grep -v '^DONE_' "$wl" | tail -1 | cut -c1-160)"
    done
    IDS=$(python3 -c "import json;print(' '.join(json.load(open('$B/skill-todo.json'))[:60]))" 2>/dev/null)
    if [ -n "$IDS" ]; then
      say "scoring the todo list through score:ai instead (claude could not)"
      docker compose run --rm -T pipeline npm run --silent score:ai -- --profile "$SLUG" $IDS >>"$LOG" 2>&1
      say "score:ai exit $?"
    fi
  fi
fi

# --- 3. letters: none here --------------------------------------------------
# Claude is no longer asked for letters, and nothing here falls back to another
# letter writer (21 October 2026, Danny's decision). The autopilot sends only
# documents written from the role's current research (research/fresh.ts), and a
# letter written here is written from none, so it could never be sent: every
# one was a Claude call for nothing. The apply cycle's prepare step writes each
# role's resume and letter from its research, just in time, on the key, inside
# the $5 daily ceiling. This script keeps the scoring.

# --- 4. documents, then the gate ---------------------------------------------
say "rendering resumes"
docker compose run --rm -T pipeline npm run --silent render -- --profile "$SLUG" >>"$LOG" 2>&1

say "validating"
docker compose run --rm -T pipeline npm run --silent validate -- --profile "$SLUG" >>"$LOG" 2>&1
VALID=$?
say "validate exit $VALID"

if [ -n "$NO_APPLY" ]; then
  say "--no-apply given; stopping before the autopilot"
  continue
fi

# The same gate pi-daily.sh applies, and for the same reason: a guardrail
# violation means non-compliant output reached the jobs directory, and the next
# step is the one that sends documents to employers.
if [ "$VALID" -ne 0 ]; then
  say "validate failed — NOT applying for $SLUG. Fix the errors it named first."
  continue
fi

# --- 5. a live session, then apply -------------------------------------------
# Checked, and signed in again only when the check fails. It used to sign in
# unconditionally, which mailed a code every day whether the session was dead
# or not.
say "checking the SEEK session"
if docker compose run --rm -T pipeline npm run --silent apply -- --profile "$SLUG" --heartbeat >>"$LOG" 2>&1; then
  say "session is live; no sign-in needed"
else
  say "session is dead; signing in again without a person"
  docker compose run --rm -T pipeline sh -c \
    "Xvfb :99 -screen 0 1440x1000x24 >/tmp/xvfb-skill.log 2>&1 & sleep 3; export DISPLAY=:99; npm run --silent apply -- --profile $SLUG --seek-login --auto-code --login-timeout 5" >>"$LOG" 2>&1
  say "sign-in exit $?"
fi

say "autopilot"
docker compose run --rm -T -e AUTOPILOT_MAX_MINUTES="${AUTOPILOT_MAX_MINUTES:-60}" pipeline npm run --silent apply -- --profile "$SLUG" --autopilot >>"$LOG" 2>&1
AP=$?
say "autopilot exit $AP"
[ "$AP" -ne 0 ] && say "autopilot did not succeed for $SLUG (exit $AP); see the lines above"
say "===== skill-apply finished: $SLUG ====="
done

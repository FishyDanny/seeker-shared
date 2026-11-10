#!/bin/sh
# Run the nightly pipeline for EVERY profile on this disk.
#
# Usage, from the Pi's project directory:
#
#   docker compose run --rm pipeline sh /app/scripts/pi-nightly-all.sh
#   docker compose run --rm pipeline sh /app/scripts/pi-nightly-all.sh --dry-run
#
# ## Why this exists
#
# Until 23 August 2026 `seeker-daily.service` ran `pi-daily.sh danny` and nothing
# else. One slug, written into a systemd unit, at a time when danny and one other
# profile were the only two that would ever exist. The other was never run on
# this host at all, and every account created through the registration page that
# shipped four days ago got a profile directory that nothing has ever scraped
# for.
#
# The symptom is the one this repository keeps naming: their dashboard is empty,
# and an empty dashboard is exactly what a quiet fortnight in their field looks
# like. Nothing anywhere says "this profile has never been run". They would have
# concluded the job market was bad.
#
# ## Why a wrapper rather than a loop inside pi-daily.sh
#
# `pi-daily.sh` is per-profile all the way through: it stamps a start time,
# aborts with a reason, and writes one report at the end keyed to one slug.
# Making `$SLUG` a list would mean unpicking all of that. This keeps that script
# exactly as it is and makes iteration a separate concern -- and one profile's
# failure cannot take the others down with it, which is the entire point.
#
# One container for all of them rather than one container each: the image is the
# same, and `docker compose run` costs a few seconds of startup per invocation
# that adds up across a growing list.

set -u

PROFILES_DIR="${SEEKER_PROFILES_DIR:-/app/profiles}"

log() {
  echo "[nightly-all] $(date '+%Y-%m-%d %H:%M:%S') $*"
}

log "===== all profiles ====="

# Disk first. A full SD card makes every step below fail in its own way, and
# the run report is the last thing that would be written. One gigabyte is the
# floor: a night's raw ads are a few megabytes, and the build cache is what
# actually fills this disk.
FREE_KB=$(df -Pk /app/sync 2>/dev/null | awk 'NR==2 {print $4}')
if [ -n "$FREE_KB" ] && [ "$FREE_KB" -lt 1048576 ]; then
  log "FAILED: only $((FREE_KB / 1024)) MB free on the volume holding sync/. Nothing was run."
  log "  Free space (docker system prune, old backups, old logs) and run again."
  exit 1
fi

# One backup for the host, before anything is changed, then archives older
# than a fortnight go. It used to run inside every profile's run: nine
# profiles, nine full copies of everybody, every night, kept forever.
BACKUP_DIR="${SEEKER_BACKUP_DIR:-/app/sync/backups}"
if [ -f /app/scripts/backup.sh ]; then
  log "START backup"
  if bash /app/scripts/backup.sh "$BACKUP_DIR"; then log "OK    backup"; else log "FAIL  backup (continuing; the run does not depend on it)"; fi
  find "$BACKUP_DIR" -maxdepth 1 -type f \( -name '*.tar.gz' -o -name '*.tar.gz.enc' -o -name '*.tgz' -o -name '*.tgz.enc' \) -mtime +14 -print -delete 2>/dev/null | while read -r old; do log "pruned $old"; done
else
  log "WARNING: /app/scripts/backup.sh is not in this image. Nothing was backed up."
fi

log "reading $PROFILES_DIR"

# A profile is a directory with a USER.md in it. That is the same rule
# `profileDirs` applies in the server, and it is deliberately not "any
# directory": a half-made directory, or a stray one somebody left behind, has no
# Source of Truth and every step would produce nothing from it.
# `--only a,b` limits the run to those profiles. Everything else is still found
# and still counted, and every skip is named in the log.
#
# That last part is the whole reason this is a filter rather than a list. The bug
# this script was written to fix was a slug hardcoded in a systemd unit, where a
# profile nobody had thought about simply never ran and nothing anywhere said so.
# A filter that prints "skipped friend: not in --only" has the opposite
# property: the profile that is not being run is the one named in the log every
# morning.
ONLY=""
for arg in "$@"; do
  case "$arg" in
    --only=*) ONLY="${arg#--only=}" ;;
  esac
done
if [ -n "$ONLY" ]; then
  log "limited to: $ONLY"
fi

wanted() {
  [ -z "$ONLY" ] && return 0
  for want in $(echo "$ONLY" | tr ',' ' '); do
    [ "$want" = "$1" ] && return 0
  done
  return 1
}

# Only a profile an account owns is run. Removing an account deliberately
# leaves profiles/<slug>/ on disk, and until 24 September 2026 this loop ran
# every directory with a USER.md in it -- so a removed person's record went on
# being scraped and, with their policy on, applied for in their name, with no
# account left to see it or stop it. Consent is recorded against an account.
#
# The list comes from config/users.json through the pipeline (one reader of
# that file, not a second parser in shell). A failure to read it is a broken
# install and stops the night out loud; it is never treated as nobody owning
# anything, because that would silently stop every profile on the host.
OWNED=$(cd /app/pipeline && npm run --silent profiles:owned) || {
  log "FAILED: could not read who owns which profile (config/users.json)."
  log "  Nothing was run. A profile is only run while an account owns it."
  exit 1
}
owned() {
  for have in $OWNED; do
    [ "$have" = "$1" ] && return 0
  done
  return 1
}

SLUGS=""
COUNT=0
FOUND=0
SKIPPED=""
UNOWNED=""
for dir in "$PROFILES_DIR"/*; do
  [ -d "$dir" ] || continue
  [ -f "$dir/USER.md" ] || continue
  slug=$(basename "$dir")
  FOUND=$((FOUND + 1))
  if ! owned "$slug"; then
    UNOWNED="$UNOWNED $slug"
    continue
  fi
  if ! wanted "$slug"; then
    SKIPPED="$SKIPPED $slug"
    continue
  fi
  SLUGS="$SLUGS $slug"
  COUNT=$((COUNT + 1))
done

if [ -n "$UNOWNED" ]; then
  log "$FOUND profile(s) on disk; NOT running:$UNOWNED (no account owns them)"
fi
if [ -n "$SKIPPED" ]; then
  log "$FOUND profile(s) on disk; NOT running:$SKIPPED (not in --only)"
fi

# The denominator, said out loud, every run, including when it is zero.
#
# Zero is not a quiet night, it is a broken install -- a bind mount that did not
# attach, a wrong path, an image without profiles/ in it -- and every one of
# those produces a script that finds nothing to do and exits 0 looking exactly
# like success. docs/checks.md names this shape; a nightly run that silently
# does nothing is the most expensive place to have it, because the only symptom
# is somebody's empty dashboard days later.
log "running $COUNT profile(s):$SLUGS"
if [ "$COUNT" -eq 0 ]; then
  log "FAILED: no profiles to run in $PROFILES_DIR."
  log "  This is a broken install, not an empty night. Check that profiles/ is"
  log "  mounted into this container and that each profile has a USER.md."
  exit 1
fi

FAILED=""
FAILED_COUNT=0
OK_COUNT=0

for slug in $SLUGS; do
  log "--- $slug ---"
  # Never `set -e` around this. One profile's guardrail violation or crashed
  # scrape must not stop the others: they belong to different people, and a
  # night lost to somebody else's problem is indistinguishable to them from a
  # night when nothing was advertised.
  # The `--only` flag is ours, not pi-daily.sh's; everything else is passed
  # through, which is how `--dry-run` reaches it.
  passthrough=""
  for arg in "$@"; do
    case "$arg" in
      --only=*) ;;
      *) passthrough="$passthrough $arg" ;;
    esac
  done
  # shellcheck disable=SC2086
  if sh /app/scripts/pi-daily.sh "$slug" $passthrough; then
    OK_COUNT=$((OK_COUNT + 1))
    log "--- $slug finished ---"
  else
    status=$?
    FAILED_COUNT=$((FAILED_COUNT + 1))
    FAILED="$FAILED $slug(exit $status)"
    log "--- $slug FAILED with exit $status, continuing ---"
  fi
done

log "===== all profiles complete: $OK_COUNT ok, $FAILED_COUNT failed ====="
if [ "$FAILED_COUNT" -gt 0 ]; then
  log "failed:$FAILED"
  # Non-zero so systemd records it and `systemctl status` shows it, but only
  # after every profile has had its turn.
  exit 1
fi
exit 0

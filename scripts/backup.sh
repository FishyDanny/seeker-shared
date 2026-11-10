#!/usr/bin/env bash
# Back up the things that cannot be regenerated.
#
#   bash scripts/backup.sh                      # write to ./backups
#   bash scripts/backup.sh /mnt/usb/seeker      # write somewhere else
#   bash scripts/backup.sh --list               # what is there
#   bash scripts/backup.sh --members            # what an archive would hold, as physical paths
#   bash scripts/backup.sh --restore <archive> <target-dir>
#
# ## What is in here and why each thing is
#
# Everything Seeker holds falls into one of three categories, and only one of
# them is backed up.
#
#   **Regenerable.** Scraped ads, evaluations, resumes, letters, contacts, plans.
#   A re-scrape and a re-score rebuild all of it. Not included: it is 44 MB per
#   profile, it changes nightly, and losing it costs a night rather than a
#   record.
#
#   **Irreplaceable.** The submission ledger — the only record that an
#   application was actually sent, and losing it means applying to those
#   employers a second time where they can see it. The operator-owned files:
#   statuses, correspondence, ticked actions, notes, edited letters, confirmed
#   contacts, the answers USER.md deliberately withholds, and which applications
#   were authorised against which plan. No pipeline step can reconstruct any of
#   it.
#
#   **Per-host and irreplaceable.** config/users.json (every account and password
#   hash), config/session-secret, and profiles/ (each person's whole employment
#   history). These are deliberately never synced between hosts, which is correct
#   and is exactly why they exist in one place only.
#
# The second and third go in. The first does not.
#
# ## Why this is not sync-pi.mjs
#
# That moves artefacts between two live hosts and deliberately holds the
# operator-owned files back in both directions, because overwriting one host's
# copy with another's destroys somebody's work. Correct, and it means the most
# valuable files on the Pi exist nowhere else. A backup is one direction, dated,
# and off the machine.
#
# ## Encryption
#
# An archive contains password hashes and several people's employment histories.
# If SEEKER_BACKUP_PASSPHRASE is set the archive is encrypted with it; if not,
# the script says so plainly rather than quietly writing plaintext somewhere it
# might be synced to a cloud drive.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Paths relative to the repository root. Each is included only if it exists: a
# host with one profile and no authorisations is a normal host.
PATHS=(
  "config/users.json"
  "config/session-secret"
  "config/seeker.json"
  "config/auto-apply-policy.json"
  "profiles"
)

# Operator-owned files, per profile: every entry of OPERATOR_FILES in
# sync-pi.mjs, the ledger among them. A file that becomes operator-owned there
# and is not added here is a file with no backup, and on 22 October 2026 five
# were missing; pipeline/test/backup-coverage.test.ts now holds the two lists
# in step.
OPERATOR_FILES=(
  "submission-ledger.json"
  "status-overrides.json"
  "correspondence.json"
  "actions.json"
  "job-meta.json"
  "cover-letter-edits.json"
  "contact-state.json"
  "apply-answers.json"
  "apply-authorisations.json"
  "apply-accounts.json"
  "stages.json"
  "debriefs.json"
  "special-requests.json"
  "replies-handled.json"
  "hand-send-skips.json"
  "network.json"
  "outreach.json"
  "autopilot-pause.json"
)

# Host-local files that cannot be regenerated either. sync-pi.mjs keeps them
# off the wire because a push could only move them backwards, which is not the
# same as their being expendable: mail-labels.json is what stops a message
# being labelled and starred twice, and ai-usage.jsonl is the only record of
# what the model calls cost.
HOST_LOCAL_KEPT=(
  "mail-labels.json"
  "ai-usage.jsonl"
)

usage() {
  sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 1
}

list_members() {
  cd "$ROOT"
  for p in "${PATHS[@]}"; do
    [ -e "$p" ] && echo "$p"
  done
  if [ -d sync ]; then
    for dir in sync/*/; do
      [ -d "$dir" ] || continue
      for f in "${OPERATOR_FILES[@]}" "${HOST_LOCAL_KEPT[@]}"; do
        [ -f "${dir}${f}" ] && echo "${dir}${f}"
      done
    done
  fi
  true
}

# The same set the archive holds, one absolute physical path per line, for
# an external restic job. Physical, because on the Pi
# `sync` is a symlink to /home/pi/seeker-data/sync, restic stores a path as
# it is given, and the purge for a deleted account excludes the physical one.
do_members() {
  local members
  members="$(list_members)"
  if [ -z "$members" ]; then
    echo "backup: nothing to back up under $ROOT — no config, no profiles, no operator files." >&2
    exit 1
  fi
  local root_p sync_p=""
  root_p="$(cd "$ROOT" && pwd -P)"
  [ -d "$ROOT/sync" ] && sync_p="$(cd "$ROOT/sync" && pwd -P)"
  while IFS= read -r m; do
    case "$m" in
      sync/*) echo "$sync_p/${m#sync/}" ;;
      *) echo "$root_p/$m" ;;
    esac
  done <<< "$members"
}

do_backup() {
  local dest="${1:-$ROOT/backups}"
  mkdir -p "$dest"
  local stamp
  stamp="$(date -u '+%Y%m%dT%H%M%SZ')"
  local host="${SEEKER_HOST:-$(hostname)}"
  local base="seeker-${host}-${stamp}"

  local members
  members="$(list_members)"
  if [ -z "$members" ]; then
    echo "backup: nothing to back up under $ROOT — no config, no profiles, no operator files."
    echo "        That is not a successful empty backup. Check you are in the right place."
    exit 1
  fi

  echo "backing up:"
  echo "$members" | sed 's/^/  /'

  local archive="$dest/$base.tar.gz"
  # --force-local: on Windows, GNU tar reads "C:/..." as host:path and tries to
  # reach a machine called C. The deploy test was silently passing over an empty
  # archive for exactly this reason.
  # shellcheck disable=SC2086
  (cd "$ROOT" && echo "$members" | tar --force-local -czf "$archive" -T -)

  if [ -n "${SEEKER_BACKUP_PASSPHRASE:-}" ]; then
    if ! command -v openssl >/dev/null 2>&1; then
      echo "backup: SEEKER_BACKUP_PASSPHRASE is set but openssl is not installed."
      echo "        Refusing to leave an unencrypted archive where an encrypted one was asked for."
      rm -f "$archive"
      exit 1
    fi
    openssl enc -aes-256-cbc -pbkdf2 -salt \
      -in "$archive" -out "$archive.enc" -pass env:SEEKER_BACKUP_PASSPHRASE
    rm -f "$archive"
    archive="$archive.enc"
    echo "encrypted with SEEKER_BACKUP_PASSPHRASE"
  else
    echo ""
    echo "NOT ENCRYPTED. This archive contains password hashes and several people's"
    echo "employment histories. Set SEEKER_BACKUP_PASSPHRASE before copying it anywhere"
    echo "that is not this machine."
  fi

  echo ""
  echo "wrote $archive ($(du -h "$archive" | cut -f1))"

  # Verify rather than assume. An archive nobody has opened is a hypothesis, and
  # the cheapest moment to find out it is empty is now.
  if [ "${archive##*.}" != "enc" ]; then
    local count
    count="$(tar --force-local -tzf "$archive" | wc -l)"
    if [ "$count" -lt 1 ]; then
      echo "backup: the archive is EMPTY. Not a successful backup."
      exit 1
    fi
    echo "verified: $count entries readable"
  fi
}

do_list() {
  local dest="${1:-$ROOT/backups}"
  if [ ! -d "$dest" ]; then
    echo "no backups in $dest"
    exit 0
  fi
  ls -lh "$dest" | tail -n +2
}

do_restore() {
  local archive="$1"
  local target="$2"
  [ -f "$archive" ] || { echo "restore: no such archive: $archive"; exit 1; }

  # Never into the live tree by accident. A restore is an overwrite of the one
  # copy of somebody's account file, and doing it into a directory that has to be
  # named explicitly is the difference between a recovery and an incident.
  if [ "$(cd "$target" 2>/dev/null && pwd)" = "$ROOT" ]; then
    echo "restore: refusing to extract over the live repository."
    echo "         Extract somewhere else and copy across what you actually want."
    exit 1
  fi

  mkdir -p "$target"
  if [ "${archive##*.}" = "enc" ]; then
    [ -n "${SEEKER_BACKUP_PASSPHRASE:-}" ] || {
      echo "restore: this archive is encrypted and SEEKER_BACKUP_PASSPHRASE is not set."
      exit 1
    }
    openssl enc -d -aes-256-cbc -pbkdf2 -in "$archive" -pass env:SEEKER_BACKUP_PASSPHRASE |
      tar --force-local -xzf - -C "$target"
  else
    tar --force-local -xzf "$archive" -C "$target"
  fi
  echo "restored into $target"
  echo ""
  echo "Nothing has been copied into the live tree. Look at what came out, then move"
  echo "across only what you meant to."
}

case "${1:-}" in
  --list) shift; do_list "${1:-}" ;;
  --members) do_members ;;
  --restore)
    shift
    [ $# -eq 2 ] || usage
    do_restore "$1" "$2"
    ;;
  -h|--help) usage ;;
  *) do_backup "${1:-}" ;;
esac

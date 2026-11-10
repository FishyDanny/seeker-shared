#!/usr/bin/env bash
# Install Seeker's timers on the Pi, at the scope the units say they want.
#
#   bash deploy/install-timers.sh          # report what is installed where
#   bash deploy/install-timers.sh --apply  # install as user units
#
# ## The scope question, settled
#
# Both unit files say to install them as **user** units, and both were installed
# system-scope in `/etc/systemd/system/`. It works, so nothing complained, and
# that is exactly the shape of problem worth fixing before somebody later fixes
# the wrong thing: the file and the reality disagree, and the file is the thing
# a person reads.
#
# User scope is the right answer, and the reasons are checkable rather than
# stylistic:
#
#   - `WorkingDirectory=/home/pi/seeker` and everything under it belongs to
#     danny, as does the Docker socket group membership. A system unit runs this
#     as root against one person's files, which on a machine that now holds more
#     than one person's profiles is the wrong default even when it works.
#   - The usual objection to user units — "they only run while somebody is
#     logged in" — does not apply here: `loginctl show-user danny -p Linger`
#     reports `Linger=yes` on this host, which is the whole point of the
#     `enable-linger` line the unit header already carries.
#
# ## Why this script does not remove the system copy itself
#
# Removing a unit from `/etc/systemd/system` needs root, and a script that
# quietly sudo-removes a running timer is not something to leave lying in a
# repository. It prints the two commands and stops. The person runs them.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APPLY="no"
[ "${1:-}" = "--apply" ] && APPLY="yes"

UNITS="seeker-daily seeker-email-scan seeker-skill-apply seeker-apply-cycle seeker-recheck seeker-mail-label seeker-digest seeker-memory-sample"
PROBLEMS=0

echo "Seeker timers"
echo ""

for unit in $UNITS; do
  system_path="/etc/systemd/system/${unit}.timer"
  user_path="$HOME/.config/systemd/user/${unit}.timer"

  where=""
  [ -f "$system_path" ] && where="system"
  [ -f "$user_path" ] && where="${where:+$where and }user"
  [ -z "$where" ] && where="nowhere"

  echo "  $unit: installed $where"

  if [ -f "$system_path" ]; then
    PROBLEMS=$((PROBLEMS + 1))
    echo "      the unit header says to install this as a user unit. It is at system scope,"
    echo "      which runs it as root against /home/pi/seeker. Remove it with:"
    echo "        sudo systemctl disable --now ${unit}.timer"
    echo "        sudo rm /etc/systemd/system/${unit}.timer /etc/systemd/system/${unit}.service"
  fi
done

if [ "$APPLY" != "yes" ]; then
  echo ""
  echo "Nothing installed. Re-run with --apply to install the user units."
  # A mismatch is worth a non-zero exit so this can be a check rather than only
  # a report - the same shape as `npm run report -- --check`.
  exit $([ "$PROBLEMS" -gt 0 ] && echo 1 || echo 0)
fi

echo ""
if [ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null || echo no)" != "yes" ]; then
  # Refused rather than warned. Without lingering, a user timer fires only while
  # a session happens to be open, which means it runs whenever somebody SSHes in
  # and never otherwise - a nightly job that looks installed and is not.
  echo "Linger is not enabled for $USER, so a user timer would only fire while you are"
  echo "logged in. That is a nightly run that looks installed and is not. Enable it first:"
  echo "  sudo loginctl enable-linger $USER"
  exit 1
fi

mkdir -p "$HOME/.config/systemd/user"
for unit in $UNITS; do
  cp "$HERE/${unit}.service" "$HERE/${unit}.timer" "$HOME/.config/systemd/user/"
done
systemctl --user daemon-reload
for unit in $UNITS; do
  systemctl --user enable --now "${unit}.timer"
done

echo ""
systemctl --user list-timers 'seeker*' --all --no-pager
echo ""
echo "Installed as user units. Watch a run with:"
echo "  journalctl --user -u seeker-daily.service -f"

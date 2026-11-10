#!/bin/sh
# The one-time SEEK sign-in, on a machine with no screen.
#
# Run it on the Pi:
#
#   cd ~/seeker
#   docker compose run --rm --service-ports pipeline sh /app/scripts/seek-login-pi.sh danny
#
# A second argument sets the sign-in window in minutes (default 15):
#
#   ... sh /app/scripts/seek-login-pi.sh danny 20
#
# Then, from your workstation, in another terminal:
#
#   ssh -N -L 5900:127.0.0.1:5900 pi@seeker-host.local
#
# and point any VNC viewer at localhost:5900. A browser window is waiting on
# SEEK. Sign in normally, including two-factor. The script notices the token
# appear, saves the session into sync/<slug>/seek-session.json, and exits on its
# own. Nothing here ever sees the password: it is typed into SEEK's own page in a
# browser, and what is kept is the resulting cookie.
#
# ## Why a tunnel rather than an open port
#
# Compose publishes 5900 on the host's loopback only, so nothing on the LAN can
# reach it. For the few minutes this runs, whoever can open that port is looking
# at — and can type into — a browser in the middle of signing in to a real
# account. An open, passwordless VNC would be a worse hole than the credential it
# exists to create.
#
# ## Why x11vnc is NOT bound to the container's loopback, though it once was
#
# It used to run with `-localhost`, described here as the load-bearing flag. That
# combination cannot work, and it is why this script had never once produced a
# session: a published port reaches a container over the bridge interface, so
# docker-proxy connects to the container's eth0 address and `-localhost` binds
# only to 127.0.0.1 *inside the container*. The host port therefore accepted
# every connection and closed it immediately, which over an SSH tunnel looks
# exactly like a viewer that cannot attach.
#
# The security property it was reaching for is real, so it is kept by a means
# that survives contact with Docker: a random per-run password, generated here
# and printed once. Host-loopback publishing still does the outer job; the
# password covers what `-localhost` was actually guarding against, which is
# anything else able to reach the container's own network.
#
# ## Why the Pi gets its own session rather than a copy of the workstation's
#
# `sync-pi.mjs` refuses to move `seek-session.json` between hosts, and that
# refusal is deliberate: the file is a bearer credential, and a second copy on a
# second machine is a second thing that stays valid with nobody watching it. Each
# host that needs one makes its own, and deleting one signs out only that host.

set -eu

SLUG="${1:-danny}"

# Minutes to wait for the sign-in. Longer than the five the login itself
# defaults to, because on this path the clock starts when the container starts
# and the operator still has to open a tunnel, attach a VNC viewer and get
# through two-factor before they can type anything. The first real attempt timed
# out having saved nothing.
LOGIN_TIMEOUT="${2:-15}"

export DISPLAY=:99

echo "[seek-login-pi] starting a virtual screen"
Xvfb :99 -screen 0 1440x1000x24 >/tmp/xvfb.log 2>&1 &
XVFB_PID=$!

# Give the X server a moment to create its socket. Chromium fails immediately and
# unhelpfully against a display that is not up yet.
sleep 2

# A fresh password every run, never stored and never reused. Eight characters is
# what the VNC protocol actually carries — its DES-based challenge truncates at
# eight, so a longer one would be security theatre rather than security.
VNC_PASS="$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 8)"
x11vnc -storepasswd "$VNC_PASS" /tmp/vncpass >/dev/null 2>&1

echo "[seek-login-pi] starting VNC (published on the Pi's loopback only)"
x11vnc -display :99 -rfbauth /tmp/vncpass -forever -shared -quiet >/tmp/x11vnc.log 2>&1 &
VNC_PID=$!

cleanup() {
  kill "$VNC_PID" 2>/dev/null || true
  kill "$XVFB_PID" 2>/dev/null || true
  rm -f /tmp/vncpass
}
trap cleanup EXIT INT TERM

cat <<EOF

  ------------------------------------------------------------------
  From your workstation:

      ssh -N -L 5900:127.0.0.1:5900 pi@seeker-host.local

  then open a VNC viewer on   localhost:5900
  VNC password (this run only):   ${VNC_PASS}

  A browser is waiting on seek.com.au. Sign in there.
  This process never sees your password. It waits for the session
  and saves it by itself. You have ${LOGIN_TIMEOUT} minutes.
  ------------------------------------------------------------------

EOF

cd /app/pipeline
npm run --silent apply -- --profile "$SLUG" --seek-login --login-timeout "$LOGIN_TIMEOUT"

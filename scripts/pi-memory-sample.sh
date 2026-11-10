#!/bin/sh
# Sample the Pi's memory through the morning run.
#
#   pi-memory-sample.sh <seconds> [interval-seconds, default 30]
#
# Appends one row per interval to memory-samples.csv:
#
#   at,mem_available_kib,swap_used_kib
#
# where swap_used_kib is SwapTotal minus SwapFree. The header is written only to
# an empty file, so a run that starts again carries on the same file.
#
# Temporary. Stage 3 of the Kubernetes design
# (a private design note) installs k3s only
# if the morning run's measured peak, plus the cluster's idle overhead, still
# leaves a gigabyte available, and nobody had measured the peak. Started by
# seeker-memory-sample.timer at 08:20 for eight hours; removed at stage 7.

set -u

DURATION="${1:?usage: pi-memory-sample.sh <seconds> [interval-seconds]}"
INTERVAL="${2:-30}"
OUT="${SEEKER_MEMORY_SAMPLES:-/home/pi/seeker-data/memory-samples.csv}"
MEMINFO="${SEEKER_MEMINFO:-/proc/meminfo}"

[ -s "$OUT" ] || echo "at,mem_available_kib,swap_used_kib" >> "$OUT"

START=$(date +%s)
while :; do
  awk -v at="$(date -u +%Y-%m-%dT%H:%M:%SZ)" '
    /^MemAvailable:/ { avail = $2 }
    /^SwapTotal:/ { total = $2 }
    /^SwapFree:/ { free = $2 }
    END { printf "%s,%d,%d\n", at, avail, total - free }
  ' "$MEMINFO" >> "$OUT"
  [ $(( $(date +%s) - START )) -ge "$DURATION" ] && break
  sleep "$INTERVAL"
done
exit 0

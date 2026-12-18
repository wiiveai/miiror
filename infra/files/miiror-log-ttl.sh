#!/bin/bash
# Installed on the VM as /usr/local/bin/miiror-log-ttl by the startup script
# and run every 10 minutes by miiror-log-ttl.timer.
#
# The edge deletes request log lines before they reach LOG_TTL_HOURS, but only
# while it runs. If it is stopped or can't start, nothing would, and the lines
# would sit on disk past the TTL. This does the same job while the edge is
# down: it drops every line that would pass the TTL before the next run. It
# leaves a running edge's file alone.
#
# It prints nothing from the log.
set -euo pipefail

# Sets LOG_FILE and LOG_TTL_HOURS, the same values the edge is given.
# shellcheck disable=SC1090,SC1091
. "${MIIROR_EDGE_ENV:-/etc/miiror/edge.env}"

if systemctl is-active --quiet miiror-edge.service; then
  exit 0
fi

# What the edge leaves behind if it dies halfway through a prune.
rm -f "$LOG_FILE.tmp"
[[ -f "$LOG_FILE" ]] || exit 0

# 15 minutes early: the timer comes round every 10.
cutoff=$(($(date +%s) - LOG_TTL_HOURS * 3600 + 900))

# A line is {"t":<unix seconds>,...}. One that doesn't start that way is
# dropped, as the edge does. The file is rewritten in place so it keeps its
# owner and mode.
keep="$(mktemp "$LOG_FILE.ttl.XXXXXX")"
trap 'rm -f "$keep"' EXIT
awk -v cutoff="$cutoff" 'match($0, /^[{]"t":[0-9]+/) && substr($0, 6, RLENGTH - 5) + 0 > cutoff' "$LOG_FILE" >"$keep"
cat "$keep" >"$LOG_FILE"

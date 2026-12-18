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
# The same goes for the opt-in rarity hashes in COUNTS_FILE. The edge deletes
# them when their salt period (RARITY_SALT_DAYS) ends, but only while it
# runs. While it is down, this empties them once the period is over. The
# daily counters in that file are kept.
#
# It prints nothing from the log or the counts file.
set -euo pipefail

# Sets LOG_FILE, LOG_TTL_HOURS, COUNTS_FILE and RARITY_SALT_DAYS, the same
# values the edge is given.
# shellcheck disable=SC1090,SC1091
. "${MIIROR_EDGE_ENV:-/etc/miiror/edge.env}"

if systemctl is-active --quiet miiror-edge.service; then
  exit 0
fi

# The counts file is one line the edge writes with its keys in a fixed order:
#   {"days":{...},"rarity":{"period":<n>,"salt":"...","total":<n>,"hashes":{...}}}
# period is days since 1970 divided by RARITY_SALT_DAYS. When that is no
# longer the current one, everything from "rarity" on is replaced with an
# empty period 0, which the edge takes as a finished period when it starts
# and makes a new salt. A file that isn't in that shape is left alone.
counts="${COUNTS_FILE:-}"
if [[ -n "$counts" ]]; then
  # What the edge leaves behind if it dies halfway through a save.
  rm -f "$counts.tmp"
  salt_days="${RARITY_SALT_DAYS:-30}"
  period=$(($(date +%s) / 86400 / salt_days))
  if [[ -f "$counts" ]] && grep -q '"hashes":{"' "$counts" &&
    ! grep -q "\"rarity\":{\"period\":$period,\"salt\"" "$counts"; then
    emptied="$(mktemp "$counts.ttl.XXXXXX")"
    trap 'rm -f "$emptied"' EXIT
    sed -E 's/"rarity":\{"period":.*$/"rarity":{"period":0,"salt":"","total":0,"hashes":{}}}/' "$counts" >"$emptied"
    # Only if it still holds the daily counters and the hashes are gone.
    if grep -q '^{"days":{' "$emptied" && ! grep -q '"hashes":{"' "$emptied"; then
      cat "$emptied" >"$counts"
    fi
    rm -f "$emptied"
    trap - EXIT
  fi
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

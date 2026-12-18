#!/bin/bash
# Runs files/miiror-log-ttl.sh against a temp log file with a stub systemctl.
# The addresses are from the documentation ranges.
#
#   bash infra/tests/log_ttl_test.sh
set -euo pipefail

script="$(cd "$(dirname "$0")/.." && pwd)/files/miiror-log-ttl.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

log="$work/requests.log"
export MIIROR_EDGE_ENV="$work/edge.env"
printf 'LOG_FILE=%s\nLOG_TTL_HOURS=24\n' "$log" >"$MIIROR_EDGE_ENV"

mkdir -p "$work/bin"
cat >"$work/bin/systemctl" <<'STUB'
#!/bin/bash
# is-active: exit 0 when the pretend edge is up.
[[ "${FAKE_EDGE:-down}" == up ]]
STUB
chmod +x "$work/bin/systemctl"
export PATH="$work/bin:$PATH"

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

now="$(date +%s)"
write_log() {
  {
    echo "{\"t\":$((now - 25 * 3600)),\"addr\":\"203.0.113.7\",\"ja4\":\"old\"}"
    echo "{\"t\":$((now - 24 * 3600 + 300)),\"addr\":\"2001:db8::7\",\"ja4\":\"nearly\"}"
    echo "{\"t\":$((now - 3600)),\"addr\":\"203.0.113.8\",\"ja4\":\"fresh\"}"
    echo "not a log line 203.0.113.9"
  } >"$log"
  chmod 0600 "$log"
  echo "half a prune 203.0.113.10" >"$log.tmp"
}

# 1. A running edge's log is left alone.
write_log
before="$(sha256sum "$log")"
FAKE_EDGE=up bash "$script" >"$work/out.log" 2>&1 || fail "must exit 0 when the edge is up"
[[ "$(sha256sum "$log")" == "$before" ]] || fail "a running edge's log must not be touched"

# 2. With the edge down, lines past the TTL go, and so does a line that would
#    pass it before the next run. A fresh line stays.
write_log
bash "$script" >"$work/out.log" 2>&1 || fail "must exit 0 when the edge is down"
grep -q '"ja4":"fresh"' "$log" || fail "a line 1 hour old must stay"
! grep -q '"ja4":"old"' "$log" || fail "a line 25 hours old must go"
! grep -q '"ja4":"nearly"' "$log" || fail "a line 5 minutes short of the TTL must go"
! grep -q 'not a log line' "$log" || fail "a line with no time must go"
[[ "$(wc -l <"$log")" -eq 1 ]] || fail "exactly 1 line must stay"
[[ ! -e "$log.tmp" ]] || fail "the edge's leftover requests.log.tmp must go"
[[ "$(stat -c %a "$log")" == 600 ]] || fail "the log must keep its mode"
[[ -z "$(find "$work" -name 'requests.log.ttl.*')" ]] || fail "no temp file may be left behind"
[[ ! -s "$work/out.log" ]] || fail "the script must print nothing"

# 3. No log file is not an error.
rm -f "$log"
bash "$script" >"$work/out.log" 2>&1 || fail "must exit 0 when there is no log"

if ((failures > 0)); then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "miiror-log-ttl: all checks passed"

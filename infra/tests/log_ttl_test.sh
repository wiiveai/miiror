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

# 4. The rarity hashes. The counts file is what the edge writes: one line,
#    days first, rarity last. The hashes here are made up.
counts="$work/counts.json"
days='"days":{"2026-12-17":{"visits":3,"section07":1,"shareTaps":0,"wiiveClicks":0,"sharedVisits":0}}'
hash_a="$(printf 'a%.0s' {1..64})"
hash_b="$(printf 'b%.0s' {1..64})"
write_counts() {
  printf '{%s,"rarity":{"period":%s,"salt":"00112233445566778899aabbccddeeff","total":3,"hashes":{"%s":2,"%s":1}}}' \
    "$days" "$1" "$hash_a" "$hash_b" >"$counts"
  chmod 0600 "$counts"
  echo "half a save $hash_a" >"$counts.tmp"
}
printf 'LOG_FILE=%s\nLOG_TTL_HOURS=24\nCOUNTS_FILE=%s\nRARITY_SALT_DAYS=30\n' "$log" "$counts" >"$MIIROR_EDGE_ENV"
this_period=$((now / 86400 / 30))

# 4a. A running edge's counts file is left alone, even past its period.
write_counts $((this_period - 1))
before="$(sha256sum "$counts")"
FAKE_EDGE=up bash "$script" >"$work/out.log" 2>&1 || fail "must exit 0 when the edge is up"
[[ "$(sha256sum "$counts")" == "$before" ]] || fail "a running edge's counts file must not be touched"

# 4b. Edge down, the salt period is still the current one: nothing changes.
write_counts "$this_period"
before="$(sha256sum "$counts")"
bash "$script" >"$work/out.log" 2>&1 || fail "must exit 0 with a current salt period"
[[ "$(sha256sum "$counts")" == "$before" ]] || fail "hashes of the current salt period must stay"
[[ ! -e "$counts.tmp" ]] || fail "the edge's leftover counts.json.tmp must go"

# 4c. Edge down, the period is over: the hashes and the salt go, the daily
#     counters stay.
write_counts $((this_period - 1))
bash "$script" >"$work/out.log" 2>&1 || fail "must exit 0 with a finished salt period"
! grep -q "$hash_a" "$counts" || fail "a hash from a finished salt period must go"
! grep -q "$hash_b" "$counts" || fail "every hash from a finished salt period must go"
! grep -q '00112233445566778899aabbccddeeff' "$counts" || fail "the old salt must go"
[[ "$(cat "$counts")" == "{$days,\"rarity\":{\"period\":0,\"salt\":\"\",\"total\":0,\"hashes\":{}}}" ]] ||
  fail "the daily counters must stay and the file must stay one the edge can read"
[[ "$(stat -c %a "$counts")" == 600 ]] || fail "the counts file must keep its mode"
[[ -z "$(find "$work" -name 'counts.json.ttl.*')" ]] || fail "no temp file may be left behind"
[[ ! -s "$work/out.log" ]] || fail "the script must print nothing"

# 4d. A counts file in some other shape is left alone, and no counts file is
#     not an error.
echo 'not a counts file "hashes":{"x":1}' >"$counts"
before="$(sha256sum "$counts")"
bash "$script" >"$work/out.log" 2>&1 || fail "must exit 0 with a counts file it can't read"
[[ "$(sha256sum "$counts")" == "$before" ]] || fail "a counts file in another shape must not be rewritten"
rm -f "$counts"
bash "$script" >"$work/out.log" 2>&1 || fail "must exit 0 when there is no counts file"

if ((failures > 0)); then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "miiror-log-ttl: all checks passed"

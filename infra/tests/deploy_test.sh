#!/bin/bash
# Runs files/miiror-deploy.sh against a pretend VM: a temp folder for
# /opt/miiror, a folder that stands in for the bucket, and stubs on PATH for
# gcloud, systemctl, curl and sleep. No network, no root, no GCP.
#
# The pretend edge is a text file. One that holds "good" answers the health
# check, anything else does not.
#
#   bash infra/tests/deploy_test.sh
set -euo pipefail

script="$(cd "$(dirname "$0")/.." && pwd)/files/miiror-deploy.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

export MIIROR_ROOT="$work/opt"
export MIIROR_ACME_DIR="$work/acme"
export MIIROR_DEPLOY_ENV="$work/deploy.env"
export MIIROR_HEALTH_TRIES=4
# The deploy runs the tracker sync as it is in this repo.
export MIIROR_TRACKERS_SYNC="$work/bin/miiror-trackers-sync"
export FAKE_BUCKET="$work/bucket"
export FAKE_LOG="$work/calls.log"
domain=miiror.example

mkdir -p "$MIIROR_ROOT/releases" "$MIIROR_ACME_DIR" "$FAKE_BUCKET/releases" "$work/bin"
printf 'MIIROR_BUCKET=fake\nMIIROR_DOMAIN=%s\n' "$domain" >"$MIIROR_DEPLOY_ENV"
: >"$FAKE_LOG"

cat >"$work/bin/gcloud" <<'STUB'
#!/bin/bash
# gcloud storage cp <src>... <dir>/,   gcloud storage rsync ... <src> <dst>
# and   gcloud storage ls <object>
set -euo pipefail
[[ "$1" == storage ]]
case "$2" in
  ls) [[ -e "$FAKE_BUCKET/${3#gs://fake/}" ]] ;;
  cp)
    shift 2
    dst="${*: -1}"
    for src in "${@:1:$#-1}"; do
      cp "$FAKE_BUCKET/${src#gs://fake/}" "$dst"
    done
    ;;
  rsync)
    src="${*: -2:1}"
    dst="${*: -1}"
    [[ -d "$FAKE_BUCKET/${src#gs://fake/}" ]] || exit 1
    cp -r "$FAKE_BUCKET/${src#gs://fake/}/." "$dst/"
    ;;
  *) exit 2 ;;
esac
STUB

cat >"$work/bin/systemctl" <<'STUB'
#!/bin/bash
echo "systemctl $*" >>"$FAKE_LOG"
exit 0
STUB

cat >"$work/bin/curl" <<'STUB'
#!/bin/bash
# Prints a status code the way --write-out '%{http_code}' does.
echo "curl ${*: -1}" >>"$FAKE_LOG"
if [[ "$(cat "$MIIROR_ROOT/current/edge" 2>/dev/null)" != good ]]; then
  printf 000
  exit 7
fi
case "${*: -1}" in
  http://127.0.0.1:80/) printf 301 ;;
  https://*/api/readout) printf '%s' "${FAKE_READOUT_STATUS:-200}" ;;
  *) printf 404 ;;
esac
STUB

printf '#!/bin/bash\nexit 0\n' >"$work/bin/sleep"
cp "$(dirname "$script")/miiror-trackers-sync.sh" "$work/bin/miiror-trackers-sync"
chmod +x "$work/bin/"*
export PATH="$work/bin:$PATH"

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

n=0
# publish <edge contents>: puts a release in the pretend bucket and sets
# $id, $edge_sum and $web_sum.
publish() {
  n=$((n + 1))
  id="$(printf '%040x' "$n")-100-$n"
  local dir="$FAKE_BUCKET/releases/$id" page="$work/page"
  mkdir -p "$dir" "$page"
  printf '%s' "$1" >"$dir/edge"
  echo "<p>$n</p>" >"$page/index.html"
  tar -czf "$dir/web.tar.gz" -C "$page" .
  edge_sum="$(sha256sum "$dir/edge" | cut -d' ' -f1)"
  web_sum="$(sha256sum "$dir/web.tar.gz" | cut -d' ' -f1)"
}

# deploy <args>: runs the script and sets $status.
deploy() {
  status=0
  bash "$script" "$@" >"$work/out.log" 2>&1 || status=$?
}

live() {
  basename "$(readlink "$MIIROR_ROOT/current" 2>/dev/null)" 2>/dev/null || true
}

restarts() {
  grep -c '^systemctl restart miiror-edge.service$' "$FAKE_LOG" || true
}

# 1. Bad arguments change nothing.
deploy 0123
[[ $status -eq 64 ]] || fail "a short release id must exit 64, got $status"
deploy "$(printf '%040x' 1)-1-1" nothex nothex
[[ $status -eq 64 ]] || fail "a bad hash must exit 64, got $status"
deploy "../../etc-1-1" "$(printf '%064x' 1)" "$(printf '%064x' 1)"
[[ $status -eq 64 ]] || fail "a release id with a path in it must exit 64, got $status"
[[ "$(restarts)" -eq 0 ]] || fail "bad arguments must not restart the edge"

# 2. The first good release goes live. The geo files jobs/geo-refresh makes
#    reach the folder GEO_DIR names, readable by the edge's own user.
mkdir -p "$FAKE_BUCKET/datasets/geo"
echo "192.0.2.77" >"$FAKE_BUCKET/datasets/geo/tor.txt"
chmod 0600 "$FAKE_BUCKET/datasets/geo/tor.txt"
publish good
first="$id"
deploy "$id" "$edge_sum" "$web_sum"
[[ $status -eq 0 ]] || fail "first deploy must pass, got $status: $(cat "$work/out.log")"
[[ "$(live)" == "$first" ]] || fail "current must point at the first release"
[[ -f "$MIIROR_ROOT/current/web/index.html" ]] || fail "the web build must be unpacked"
[[ "$(restarts)" -eq 1 ]] || fail "first deploy must restart the edge once"
[[ "$(cat "$MIIROR_ROOT/datasets/geo/tor.txt" 2>/dev/null)" == "192.0.2.77" ]] || fail "datasets/geo must be copied to the folder GEO_DIR names"
[[ "$(stat -c %A "$MIIROR_ROOT/datasets/geo/tor.txt")" == -rw-r--r-- ]] || fail "the geo files must be readable by the miiror user and writable by root only"
grep -q '^GEO_DIR=/opt/miiror/datasets/geo$' "$(dirname "$script")/startup.sh.tftpl" || fail "GEO_DIR must name the folder the deploy fills"
[[ ! -e "$MIIROR_ROOT/datasets/trackers" ]] || fail "with no snapshot in the bucket, none may appear on the VM"

# 2b. A deploy copies the tracker snapshot to the folder TRACKERS_DIR names,
#     outside the release, readable by the edge's user. Every site is made up.
mkdir -p "$FAKE_BUCKET/datasets/trackers/ne"
echo '{"line":"Tracker data: Example, CC BY 4.0."}' >"$FAKE_BUCKET/datasets/trackers/_meta.json"
echo '["news.example"]' >"$FAKE_BUCKET/datasets/trackers/_sites.json"
echo '{}' >"$FAKE_BUCKET/datasets/trackers/_top.json"
echo '{"site":"news.example","companies":[]}' >"$FAKE_BUCKET/datasets/trackers/ne/news.example.json"
# The list of hashes the upload job of trackers.yml writes.
tracker_sums() {
  rm -f "$FAKE_BUCKET/datasets/trackers/_sha256sums"
  (cd "$FAKE_BUCKET/datasets/trackers" && find . -type f -printf '%P\0' | LC_ALL=C sort -z | xargs -0 sha256sum >"$work/sums")
  mv "$work/sums" "$FAKE_BUCKET/datasets/trackers/_sha256sums"
}
tracker_sums
chmod -R go-rwx "$FAKE_BUCKET/datasets"

# 3. A file that doesn't match its hash is not installed, and the edge that is
#    live is not restarted.
publish good
deploy "$id" "$(printf '%064x' 1)" "$web_sum"
[[ $status -eq 65 ]] || fail "a wrong edge hash must exit 65, got $status"
deploy "$id" "$edge_sum" "$(printf '%064x' 1)"
[[ $status -eq 65 ]] || fail "a wrong web hash must exit 65, got $status"
[[ "$(live)" == "$first" ]] || fail "a hash mismatch must leave current alone"
[[ ! -e "$MIIROR_ROOT/releases/$id" ]] || fail "a hash mismatch must install nothing"
[[ "$(restarts)" -eq 1 ]] || fail "a hash mismatch must not restart the edge"

# 4. The same release again, with the right hashes, goes live.
deploy "$id" "$edge_sum" "$web_sum"
second="$id"
[[ $status -eq 0 && "$(live)" == "$second" ]] || fail "second deploy must go live"
[[ -s "$MIIROR_ROOT/datasets/trackers/_meta.json" && -s "$MIIROR_ROOT/datasets/trackers/ne/news.example.json" ]] ||
  fail "a deploy must copy the tracker snapshot to datasets/trackers"
[[ "$(stat -c %a "$MIIROR_ROOT/datasets/trackers/ne/news.example.json")" == 644 ]] || fail "the snapshot must be readable by the edge's user"
[[ ! -e "$MIIROR_ROOT/current/web/data" && ! -e "$MIIROR_ROOT/current/trackers" ]] || fail "the snapshot must stay outside the release"
[[ "$(cat "$MIIROR_ROOT/datasets/geo/tor.txt" 2>/dev/null)" == "192.0.2.77" ]] || fail "copying the snapshot must leave datasets/geo in place"

# 4b. A snapshot that doesn't match its hashes is not copied by a deploy, in
#     whole or in part. The deploy still goes live, with the last good one.
echo '{"site":"news.example","companies":[{"company":"Changed"}]}' >"$FAKE_BUCKET/datasets/trackers/ne/news.example.json"
echo '{"site":"half.example","companies":[]}' >"$FAKE_BUCKET/datasets/trackers/ne/half.example.json"
publish good
deploy "$id" "$edge_sum" "$web_sum"
second="$id"
[[ $status -eq 0 && "$(live)" == "$second" ]] || fail "a bad tracker snapshot must not stop a deploy, got $status"
grep -q "no tracker snapshot copied" "$work/out.log" || fail "a deploy must say the snapshot was not copied"
[[ "$(cat "$MIIROR_ROOT/datasets/trackers/ne/news.example.json")" == '{"site":"news.example","companies":[]}' ]] || fail "a deploy must keep the last good snapshot when the new one fails its hashes"
[[ ! -e "$MIIROR_ROOT/datasets/trackers/ne/half.example.json" ]] || fail "a deploy must not copy part of a snapshot that fails its hashes"
tracker_sums
chmod -R go-rwx "$FAKE_BUCKET/datasets"

# 5. A release whose edge doesn't answer is rolled back.
publish bad
before="$(restarts)"
deploy "$id" "$edge_sum" "$web_sum"
[[ $status -eq 1 ]] || fail "a release that fails its health check must exit 1, got $status"
[[ "$(live)" == "$second" ]] || fail "a failed release must roll back to the one before, current is $(live)"
[[ ! -e "$MIIROR_ROOT/releases/$id" ]] || fail "a failed release must be removed from the VM"
[[ "$(($(restarts) - before))" -eq 2 ]] || fail "a rollback restarts the edge twice: once forward, once back"
grep -q "rolled back to $second, which is live again" "$work/out.log" || fail "the output must say what it rolled back to"

# 6. With a certificate on disk the readout must answer 200 over HTTPS, and a
#    release that answers anything else is rolled back.
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 \
  -subj "/CN=$domain" -keyout "$work/key.pem" -out "$work/cert.pem" >/dev/null 2>&1
cat "$work/key.pem" "$work/cert.pem" >"$MIIROR_ACME_DIR/$domain"
publish good
FAKE_READOUT_STATUS=500 deploy "$id" "$edge_sum" "$web_sum"
[[ $status -eq 1 && "$(live)" == "$second" ]] || fail "a readout that answers 500 must roll back"
grep -q "curl https://$domain/api/readout" "$FAKE_LOG" || fail "the readout must be asked for when there is a certificate"
publish good
deploy "$id" "$edge_sum" "$web_sum"
third="$id"
[[ $status -eq 0 && "$(live)" == "$third" ]] || fail "a readout that answers 200 must go live"

# 7. A first deploy that fails has nothing to roll back to and says so.
saved="$MIIROR_ROOT"
export MIIROR_ROOT="$work/opt2"
mkdir -p "$MIIROR_ROOT/releases"
publish bad
deploy "$id" "$edge_sum" "$web_sum"
[[ $status -eq 1 ]] || fail "a failed first deploy must exit 1, got $status"
grep -q "no earlier release to roll back to" "$work/out.log" || fail "a failed first deploy must say there is nothing to roll back to"
export MIIROR_ROOT="$saved"

# 8. Old releases are cleared: the live one, the one before it and 1 more stay.
for _ in 1 2 3; do
  publish good
  deploy "$id" "$edge_sum" "$web_sum"
  [[ $status -eq 0 ]] || fail "deploy $id must pass"
done
kept="$(find "$MIIROR_ROOT/releases" -mindepth 1 -maxdepth 1 -type d | wc -l)"
[[ "$kept" -eq 3 ]] || fail "3 releases must stay on the VM, found $kept"
[[ -x "$MIIROR_ROOT/current/edge" ]] || fail "the live release must survive the clear-out"

# 9. Deploying what is already live is a no-op.
before="$(restarts)"
deploy "$id" "$edge_sum" "$web_sum"
[[ $status -eq 0 && "$(restarts)" -eq "$before" ]] || fail "deploying the live release again must do nothing"

# 10. Nothing the script printed could be a request log line or a readout.
if grep -rqE '"(addr|ja4|ip)"' "$work/out.log"; then
  fail "the script printed something that looks like a log line or a readout"
fi

if ((failures > 0)); then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "miiror-deploy: all checks passed"

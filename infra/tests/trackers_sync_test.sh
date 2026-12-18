#!/bin/bash
# Runs files/miiror-trackers-sync.sh against a pretend VM: a temp folder for
# /opt/miiror, a folder that stands in for the bucket, and a stub gcloud on
# PATH. No network, no root, no GCP. Every site in it is made up.
#
#   bash infra/tests/trackers_sync_test.sh
set -euo pipefail

script="$(cd "$(dirname "$0")/.." && pwd)/files/miiror-trackers-sync.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

export MIIROR_ROOT="$work/opt"
export MIIROR_DEPLOY_ENV="$work/deploy.env"
export MIIROR_LOCK_WAIT=1
export FAKE_BUCKET="$work/bucket"
mkdir -p "$MIIROR_ROOT" "$FAKE_BUCKET" "$work/bin"
printf 'MIIROR_BUCKET=fake\nMIIROR_DOMAIN=miiror.example\n' >"$MIIROR_DEPLOY_ENV"

cat >"$work/bin/gcloud" <<'STUB'
#!/bin/bash
# gcloud storage ls <object>   and   gcloud storage rsync --recursive
# --delete-unmatched-destination-objects <src> <dst>
set -euo pipefail
[[ "$1" == storage ]]
case "$2" in
  ls) [[ -e "$FAKE_BUCKET/${3#gs://fake/}" ]] ;;
  rsync)
    [[ " $* " == *" --recursive "* && " $* " == *" --delete-unmatched-destination-objects "* ]] || exit 2
    src="$FAKE_BUCKET/${*: -2:1}"
    src="${src/gs:\/\/fake\//}"
    dst="${*: -1}"
    [[ -d "$src" ]] || exit 1
    find "$dst" -mindepth 1 -delete
    cp -r "$src/." "$dst/"
    ;;
  *) exit 2 ;;
esac
STUB
chmod +x "$work/bin/gcloud"
export PATH="$work/bin:$PATH"

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

sync() {
  status=0
  bash "$script" >"$work/out.log" 2>&1 || status=$?
}

dest="$MIIROR_ROOT/datasets/trackers"
remote="$FAKE_BUCKET/datasets/trackers"

# sums: writes _sha256sums the way the upload job of trackers.yml does.
sums() {
  rm -f "$remote/_sha256sums"
  (cd "$remote" && find . -type f -printf '%P\0' | LC_ALL=C sort -z | xargs -0 sha256sum >"$work/sums")
  mv "$work/sums" "$remote/_sha256sums"
}

# kept <what>: the snapshot on the VM is still the last good one, and nothing
# is left beside it.
kept() {
  [[ $status -eq 65 ]] || fail "$1 must exit 65, got $status: $(cat "$work/out.log")"
  grep -q "does not match its _sha256sums" "$work/out.log" || fail "$1 must say the snapshot does not match"
  diff -r "$work/good" "$dest" >/dev/null || fail "$1 must leave the snapshot on the VM as it was"
  [[ ! -e "$MIIROR_ROOT/.trackers.new" && ! -e "$MIIROR_ROOT/.trackers.old" ]] || fail "$1 must leave no half-copied folder behind"
}

# 1. No snapshot in the bucket yet: exit 0 and make nothing.
sync
[[ $status -eq 0 ]] || fail "no snapshot in the bucket must exit 0, got $status: $(cat "$work/out.log")"
[[ ! -e "$dest" ]] || fail "no snapshot in the bucket must not make the folder"
grep -q "no snapshot at gs://fake/datasets/trackers yet" "$work/out.log" || fail "it must say there is no snapshot yet"

# 2. A snapshot is copied whole, and the edge's user can read it.
mkdir -p "$remote/ne" "$remote/ol"
echo '{"line":"Tracker data: Example, CC BY 4.0."}' >"$remote/_meta.json"
echo '["news.example","old.example"]' >"$remote/_sites.json"
echo '{}' >"$remote/_top.json"
echo '{"site":"news.example","companies":[]}' >"$remote/ne/news.example.json"
echo '{"site":"old.example","companies":[]}' >"$remote/ol/old.example.json"
sums
chmod -R go-rwx "$remote"
sync
[[ $status -eq 0 ]] || fail "a sync must exit 0, got $status: $(cat "$work/out.log")"
diff -r "$remote" "$dest" >/dev/null || fail "the snapshot on the VM must equal the one in the bucket"
[[ "$(stat -c %a "$dest/ne/news.example.json")" == 644 ]] || fail "a site file must be readable by the edge's user"
[[ "$(stat -c %a "$dest/ne")" == 755 ]] || fail "a snapshot folder must be readable by the edge's user"

# 3. The next snapshot replaces it: a site that left the dataset loses its file.
rm -r "$remote/ol"
echo '["news.example"]' >"$remote/_sites.json"
sums
sync
[[ $status -eq 0 ]] || fail "a second sync must exit 0, got $status"
[[ ! -e "$dest/ol" ]] || fail "a site that left the snapshot must lose its file on the VM"
[[ "$(cat "$dest/_sites.json")" == '["news.example"]' ]] || fail "the site list must be the new one"

# 4. If the snapshot disappears from the bucket, the one on the VM stays.
mv "$remote" "$work/parked"
sync
[[ $status -eq 0 ]] || fail "a bucket with no snapshot must exit 0, got $status"
[[ -s "$dest/_meta.json" && -s "$dest/ne/news.example.json" ]] || fail "the snapshot on the VM must stay when the bucket has none"
mv "$work/parked" "$remote"

# 5. While a deploy holds the lock, nothing is copied.
echo '["changed.example"]' >"$remote/_sites.json"
sums
(
  flock 8
  sync
  [[ $status -eq 75 ]] || { echo "FAIL: a held deploy lock must exit 75, got $status" >&2; exit 1; }
) 8>"$MIIROR_ROOT/.deploy.lock" || failures=$((failures + 1))
[[ "$(cat "$dest/_sites.json")" == '["news.example"]' ]] || fail "nothing may be copied while a deploy holds the lock"

# 5b. Run by miiror-deploy, which already holds the lock, it does not wait.
(
  flock 8
  status=0
  bash "$script" --in-deploy >"$work/out.log" 2>&1 || status=$?
  [[ $status -eq 0 ]] || { echo "FAIL: --in-deploy under the deploy's lock must exit 0, got $status" >&2; exit 1; }
) 8>"$MIIROR_ROOT/.deploy.lock" || failures=$((failures + 1))
[[ "$(cat "$dest/_sites.json")" == '["changed.example"]' ]] || fail "--in-deploy must copy the snapshot"
status=0
bash "$script" --force >"$work/out.log" 2>&1 || status=$?
[[ $status -eq 64 ]] || fail "an argument it doesn't know must exit 64, got $status"

# 6. It only ever touches datasets/trackers.
mkdir -p "$MIIROR_ROOT/datasets" "$MIIROR_ROOT/releases/keep"
echo asn >"$MIIROR_ROOT/datasets/ip2asn-combined.tsv.gz"
sync
[[ $status -eq 0 ]] || fail "a sync after the lock is free must exit 0, got $status"
[[ "$(cat "$MIIROR_ROOT/datasets/ip2asn-combined.tsv.gz")" == asn ]] || fail "another dataset must be left alone"
[[ -d "$MIIROR_ROOT/releases/keep" ]] || fail "releases must be left alone"

[[ "$(stat -c %a "$dest/_meta.json")" == 644 && ! -e "$MIIROR_ROOT/.trackers.new" && ! -e "$MIIROR_ROOT/.trackers.old" ]] || fail "a good sync must leave a readable snapshot and nothing beside it"

# 7. A snapshot is checked before it replaces the one on the VM. Each of
#    these is refused, and the last good snapshot keeps being served.
cp -R "$dest" "$work/good"
cp -R "$remote" "$work/remote.good"
restore() {
  rm -rf "$remote"
  cp -R "$work/remote.good" "$remote"
}

# 7a. An upload caught halfway: the list is there, a file it names is not.
rm "$remote/ne/news.example.json"
sync
kept "a snapshot with a listed file missing"
restore

# 7b. An upload caught halfway the other way: new files, the old list.
echo '{"site":"new.example","companies":[]}' >"$remote/ne/new.example.json"
sync
kept "a snapshot with a file its list doesn't name"
restore

# 7c. A file that is not the one that was hashed.
echo '{"site":"news.example","companies":[{"company":"Changed"}]}' >"$remote/ne/news.example.json"
sync
kept "a snapshot with a changed file"
restore

# 7d. No list at all.
rm "$remote/_sha256sums"
sync
kept "a snapshot with no _sha256sums"
restore

# 7e. A list that names a file the edge doesn't serve, with the right hash.
echo notes >"$remote/notes.txt"
sums
sync
kept "a snapshot that lists a name the edge doesn't serve"
restore
mkdir "$remote/.x"
echo '{}' >"$remote/.x/.hidden.json"
sums
sync
kept "a snapshot that lists a dotfile"
restore

# 7f. A list without one of the 3 index files.
rm "$remote/_top.json"
sums
sync
kept "a snapshot with no _top.json"
restore

# 7g. A link in the copy, even one whose target has the right hash.
cat >"$work/bin/gcloud.real" <"$work/bin/gcloud"
cat >"$work/bin/gcloud" <<'STUB'
#!/bin/bash
"$(dirname "$0")/gcloud.real" "$@" || exit $?
if [[ "$2" == rsync ]]; then
  dst="${*: -1}"
  cp "$dst/_top.json" "$dst/../top.outside"
  ln -sf ../top.outside "$dst/_top.json"
fi
STUB
chmod +x "$work/bin/gcloud" "$work/bin/gcloud.real"
sync
kept "a copy with a symlink in it"
mv "$work/bin/gcloud.real" "$work/bin/gcloud"

# 7h. After all that, the good snapshot still goes in.
echo '["news.example","back.example"]' >"$remote/_sites.json"
sums
sync
[[ $status -eq 0 ]] || fail "a good snapshot after refused ones must exit 0, got $status: $(cat "$work/out.log")"
[[ "$(cat "$dest/_sites.json")" == '["news.example","back.example"]' ]] || fail "a good snapshot after refused ones must be copied"
[[ ! -e "$dest/_sha256sums" || "$(stat -c %a "$dest/_sha256sums")" == 644 ]] || fail "the list must be readable like the rest"

if ((failures > 0)); then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "miiror-trackers-sync: all checks passed"

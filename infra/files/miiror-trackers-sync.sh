#!/bin/bash
# Installed on the VM as /usr/local/bin/miiror-trackers-sync by the startup
# script. miiror-trackers-sync.timer runs it once a day, and miiror-deploy
# runs it with --in-deploy when a release goes out.
#
# The trackers workflow builds the snapshot behind section 05 once a week and
# uploads it to datasets/trackers/ in the bucket, with _sha256sums: one line
# per file, written by the upload job from the files it checked.
#
# This copies the snapshot to a folder beside the live one, checks it, and
# only then swaps it in. A copy is refused, and the snapshot already on the VM
# stays, when a file doesn't match its hash, when a listed file is missing,
# when there is a file the list doesn't name, or when a name is not one the
# edge serves. So a sync that runs halfway through an upload changes nothing.
#
# The edge reads the files from disk on each request (TRACKERS_DIR), so there
# is nothing to restart. The snapshot is public data about websites. Nothing
# in it, and nothing this script prints, is about a visitor.
set -euo pipefail

in_deploy=0
if [[ "${1:-}" == --in-deploy ]]; then
  in_deploy=1
  shift
fi
if [[ $# -ne 0 ]]; then
  echo "usage: miiror-trackers-sync [--in-deploy]" >&2
  exit 64
fi

# Sets MIIROR_BUCKET.
# shellcheck disable=SC1090,SC1091
. "${MIIROR_DEPLOY_ENV:-/etc/miiror/deploy.env}"

# The test in infra/tests/trackers_sync_test.sh moves these. Nothing else does.
root="${MIIROR_ROOT:-/opt/miiror}"
lock_wait="${MIIROR_LOCK_WAIT:-600}"

src="gs://$MIIROR_BUCKET/datasets/trackers"
dest="$root/datasets/trackers"
# Beside datasets/, on the same disk, so the swap is a rename.
stage="$root/.trackers.new"
old="$root/.trackers.old"

# One writer at a time. miiror-deploy already holds the lock when it runs
# this. On its own, wait for a deploy that is running to finish.
if ((!in_deploy)); then
  exec 9>"$root/.deploy.lock"
  if ! flock -w "$lock_wait" 9; then
    echo "miiror-trackers-sync: a deploy held the lock for ${lock_wait}s, nothing was copied" >&2
    exit 75
  fi
fi

# Until the workflow has uploaded a snapshot there is nothing to copy. That is
# not an error: the edge answers 404 and the page names no company. A snapshot
# already on the VM is left as it is.
if ! gcloud storage ls "$src/_meta.json" >/dev/null 2>&1; then
  echo "miiror-trackers-sync: no snapshot at $src yet, nothing was changed"
  exit 0
fi

# The names the edge serves (edge/server/trackers.go), and no others.
name='(_(top|sites|meta)\.json|[a-z0-9][a-z0-9.-]/[a-z0-9][a-z0-9.-]{0,252}\.json)'

# verified <dir>: true when dir holds exactly the files _sha256sums lists,
# each with the hash it lists, and the 3 index files are among them.
verified() {
  local dir="$1" sums="$1/_sha256sums" f
  [[ -f "$sums" && ! -L "$sums" && -s "$sums" ]] || return 1
  [[ -z "$(find "$dir" -type l -print -quit)" ]] || return 1
  if LC_ALL=C grep -Evq "^[0-9a-f]{64}  $name\$" "$sums"; then
    return 1
  fi
  for f in _meta.json _sites.json _top.json; do
    grep -q "  $f\$" "$sums" || return 1
  done
  (cd "$dir" && sha256sum --check --strict --quiet _sha256sums >/dev/null 2>&1) || return 1
  [[ "$(cd "$dir" && find . -mindepth 1 -type f ! -path ./_sha256sums -printf '%P\n' | LC_ALL=C sort)" == "$(cut -c67- "$sums" | LC_ALL=C sort)" ]]
}

rm -rf "$stage" "$old"
trap 'rm -rf "$stage" "$old"' EXIT
mkdir -p "$stage"
gcloud storage rsync --recursive --delete-unmatched-destination-objects "$src" "$stage"

if ! verified "$stage"; then
  echo "miiror-trackers-sync: the snapshot at $src does not match its _sha256sums, the one on the VM was left as it was" >&2
  exit 65
fi

chmod -R a+rX,go-w "$stage"
mkdir -p "$root/datasets"
if [[ -e "$dest" ]]; then
  mv -T "$dest" "$old"
fi
mv -T "$stage" "$dest"

echo "miiror-trackers-sync: snapshot copied to $dest"

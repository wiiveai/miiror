#!/bin/bash
# Installed on the VM as /usr/local/bin/miiror-trackers-sync by the startup
# script and run once a day by miiror-trackers-sync.timer.
#
# The trackers workflow builds the snapshot behind section 05 once a week and
# uploads it to datasets/trackers/ in the bucket. miiror-deploy copies every
# dataset when a release goes out. This copies the snapshot on the days
# between, so a new one reaches the page without a deploy.
#
# The edge reads the files from disk on each request (TRACKERS_DIR), so there
# is nothing to restart. The snapshot is public data about websites. Nothing
# in it, and nothing this script prints, is about a visitor.
set -euo pipefail

# Sets MIIROR_BUCKET.
# shellcheck disable=SC1090,SC1091
. "${MIIROR_DEPLOY_ENV:-/etc/miiror/deploy.env}"

# The test in infra/tests/trackers_sync_test.sh moves these. Nothing else does.
root="${MIIROR_ROOT:-/opt/miiror}"
lock_wait="${MIIROR_LOCK_WAIT:-600}"

src="gs://$MIIROR_BUCKET/datasets/trackers"
dest="$root/datasets/trackers"

# A deploy copies the datasets too. Wait for one that is running to finish.
exec 9>"$root/.deploy.lock"
if ! flock -w "$lock_wait" 9; then
  echo "miiror-trackers-sync: a deploy held the lock for ${lock_wait}s, nothing was copied" >&2
  exit 75
fi

# Until the workflow has uploaded a snapshot there is nothing to copy. That is
# not an error: the edge answers 404 and the page names no company. A snapshot
# already on the VM is left as it is.
if ! gcloud storage ls "$src/_meta.json" >/dev/null 2>&1; then
  echo "miiror-trackers-sync: no snapshot at $src yet, nothing was changed"
  exit 0
fi

mkdir -p "$dest"
gcloud storage rsync --recursive --delete-unmatched-destination-objects "$src" "$dest"
chmod -R a+rX,go-w "$dest"

echo "miiror-trackers-sync: snapshot copied to $dest"

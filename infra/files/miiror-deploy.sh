#!/bin/bash
# Installed on the VM as /usr/local/bin/miiror-deploy by the startup script.
# The deploy workflow runs it over SSH: sudo miiror-deploy <commit sha>
#
# It copies one release from the bucket, adds the licensed fonts and the
# datasets, points /opt/miiror/current at it and restarts the edge.
#
# It never prints the edge's journal. That holds request logs, and this
# script's output ends up in a CI log that outlives the log TTL.
set -euo pipefail

release="${1:-}"
if [[ ! "$release" =~ ^[0-9a-f]{40}$ ]]; then
  echo "usage: miiror-deploy <40-character commit sha>" >&2
  exit 64
fi

# Sets MIIROR_BUCKET.
# shellcheck disable=SC1091
. /etc/miiror/deploy.env

root=/opt/miiror
dest="$root/releases/$release"
src="gs://$MIIROR_BUCKET"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

gcloud storage cp "$src/releases/$release/edge" "$src/releases/$release/web.tar.gz" "$tmp/"

rm -rf "$dest"
mkdir -p "$dest/web/fonts" "$root/datasets"
install -m 0755 "$tmp/edge" "$dest/edge"
tar -xzf "$tmp/web.tar.gz" -C "$dest/web" --no-same-owner --no-same-permissions

# Fonts and datasets are not in the repo. A bucket that does not hold them yet
# is not an error: the page falls back to system fonts and the edge leaves out
# the signals it has no dataset for.
gcloud storage rsync --recursive --delete-unmatched-destination-objects "$src/fonts" "$dest/web/fonts" ||
  echo "miiror-deploy: no fonts copied from $src/fonts" >&2
gcloud storage rsync --recursive --delete-unmatched-destination-objects "$src/datasets" "$root/datasets" ||
  echo "miiror-deploy: no datasets copied from $src/datasets" >&2

chmod -R a+rX,go-w "$dest" "$root/datasets"

ln -sfn "$dest" "$root/current.new"
mv -T "$root/current.new" "$root/current"

systemctl restart miiror-edge.service
sleep 3
if ! systemctl is-active --quiet miiror-edge.service; then
  echo "miiror-deploy: miiror-edge.service did not stay up on $release" >&2
  exit 1
fi

# Keep this release and the 2 before it.
find "$root/releases" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' |
  sort -rn | tail -n +4 | cut -d' ' -f2- | xargs -r rm -rf

echo "miiror-deploy: $release is live"

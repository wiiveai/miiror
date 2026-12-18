#!/bin/bash
# Installed on the VM as /usr/local/bin/miiror-deploy by the startup script.
# The deploy workflow runs it over SSH:
#
#   sudo miiror-deploy <release id> <sha256 of edge> <sha256 of web.tar.gz>
#
# A release id is <commit sha>-<run id>-<run attempt>, the folder the workflow
# uploaded to under releases/ in the bucket.
#
# It copies that release from the bucket and checks both files against the
# hashes the workflow took before it uploaded them. Then it adds the licensed
# fonts and the datasets, points /opt/miiror/current at the release, restarts
# the edge and asks it for a page on localhost. If the edge doesn't answer, it
# points current back at the release that was live before and restarts again.
#
# It never prints the edge's request log or a response body. This script's
# output ends up in a CI log that outlives the log TTL.
set -euo pipefail

usage() {
  echo "usage: miiror-deploy <release id> <sha256 of edge> <sha256 of web.tar.gz>" >&2
  exit 64
}

release="${1:-}"
edge_sha256="${2:-}"
web_sha256="${3:-}"
[[ $# -eq 3 ]] || usage
[[ "$release" =~ ^[0-9a-f]{40}-[0-9]+-[0-9]+$ ]] || usage
[[ "$edge_sha256" =~ ^[0-9a-f]{64}$ ]] || usage
[[ "$web_sha256" =~ ^[0-9a-f]{64}$ ]] || usage

# Sets MIIROR_BUCKET and MIIROR_DOMAIN.
# shellcheck disable=SC1090,SC1091
. "${MIIROR_DEPLOY_ENV:-/etc/miiror/deploy.env}"

# The tests in infra/tests/deploy_test.sh move these. Nothing else does.
root="${MIIROR_ROOT:-/opt/miiror}"
acme_dir="${MIIROR_ACME_DIR:-/var/lib/miiror/acme}"
health_tries="${MIIROR_HEALTH_TRIES:-30}"
trackers_sync="${MIIROR_TRACKERS_SYNC:-/usr/local/bin/miiror-trackers-sync}"

unit=miiror-edge.service
dest="$root/releases/$release"
src="gs://$MIIROR_BUCKET"

# One deploy at a time.
exec 9>"$root/.deploy.lock"
if ! flock -n 9; then
  echo "miiror-deploy: another deploy is running" >&2
  exit 75
fi

previous=""
if [[ -L "$root/current" ]]; then
  previous="$(readlink "$root/current")"
fi
if [[ "$previous" == "$dest" ]]; then
  echo "miiror-deploy: $release is already live"
  exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

gcloud storage cp "$src/releases/$release/edge" "$src/releases/$release/web.tar.gz" "$tmp/"

# Nothing is installed unless both files are the ones the workflow built.
if ! printf '%s  %s\n' "$edge_sha256" "$tmp/edge" "$web_sha256" "$tmp/web.tar.gz" | sha256sum --check --quiet -; then
  echo "miiror-deploy: $release does not match its hashes, nothing was changed" >&2
  exit 65
fi

rm -rf "$dest"
mkdir -p "$dest/web/fonts" "$root/datasets/geo"
install -m 0755 "$tmp/edge" "$dest/edge"
tar -xzf "$tmp/web.tar.gz" -C "$dest/web" --no-same-owner --no-same-permissions

# Fonts and datasets are not in the repo. A bucket that does not hold them yet
# is not an error: the page falls back to system fonts.
gcloud storage rsync --recursive --delete-unmatched-destination-objects "$src/fonts" "$dest/web/fonts" ||
  echo "miiror-deploy: no fonts copied from $src/fonts" >&2
gcloud storage rsync --recursive --delete-unmatched-destination-objects "$src/datasets/geo" "$root/datasets/geo" ||
  echo "miiror-deploy: no geo files copied from $src/datasets/geo" >&2

# The tracker snapshot, datasets/trackers, which the edge serves from
# TRACKERS_DIR. It is not copied in place: miiror-trackers-sync copies it to
# one side, checks every file against the snapshot's own list of hashes, and
# swaps it in only when all of it is there. The same script runs once a day
# between deploys. A snapshot that fails the check does not stop the deploy:
# the one already on the VM stays.
if [[ -x "$trackers_sync" ]]; then
  "$trackers_sync" --in-deploy ||
    echo "miiror-deploy: no tracker snapshot copied from $src/datasets/trackers" >&2
fi

chmod -R a+rX,go-w "$dest" "$root/datasets"

point_current_at() {
  ln -sfn "$1" "$root/current.new"
  mv -T "$root/current.new" "$root/current"
}

http_status() {
  curl --silent --output /dev/null --max-time 5 --write-out '%{http_code}' "$@" || true
}

# True once the certificate for the domain is on disk and not about to expire.
# Until then the edge refuses every visitor handshake, so HTTPS can't be asked.
have_certificate() {
  [[ -s "$acme_dir/$MIIROR_DOMAIN" ]] &&
    openssl x509 -checkend 3600 -noout -in "$acme_dir/$MIIROR_DOMAIN" >/dev/null 2>&1
}

# One look at the edge on localhost: the unit is up, port 80 redirects, and if
# there is a certificate, /api/readout answers 200 on port 443. Status codes
# only: the body is never read.
answers() {
  systemctl is-active --quiet "$unit" || return 1
  [[ "$(http_status "http://127.0.0.1:80/")" == 301 ]] || return 1
  if have_certificate; then
    [[ "$(http_status --insecure --resolve "$MIIROR_DOMAIN:443:127.0.0.1" "https://$MIIROR_DOMAIN/api/readout")" == 200 ]] || return 1
  fi
}

# Healthy means it answered twice in a row, a second apart, so a binary that
# starts, answers once and dies does not pass.
healthy() {
  local i passes=0
  for ((i = 0; i < health_tries; i++)); do
    sleep 1
    if answers; then
      passes=$((passes + 1))
      if ((passes == 2)); then
        return 0
      fi
    else
      passes=0
    fi
  done
  return 1
}

point_current_at "$dest"
systemctl restart "$unit"

if ! healthy; then
  echo "miiror-deploy: $release failed its health check on localhost" >&2
  if [[ -n "$previous" && -x "$previous/edge" ]]; then
    point_current_at "$previous"
    systemctl restart "$unit"
    rm -rf "$dest"
    if healthy; then
      echo "miiror-deploy: rolled back to $(basename "$previous"), which is live again" >&2
    else
      echo "miiror-deploy: rolled back to $(basename "$previous"), and it fails the health check too" >&2
    fi
  else
    echo "miiror-deploy: there is no earlier release to roll back to, $release was left in place" >&2
  fi
  exit 1
fi

# Keep this release, the one before it, and 1 more.
find "$root/releases" -mindepth 1 -maxdepth 1 -type d ! -path "$dest" ! -path "${previous:-$dest}" -printf '%T@ %p\n' |
  sort -rn | tail -n +2 | cut -d' ' -f2- | xargs -r -d '\n' rm -rf

echo "miiror-deploy: $release is live"

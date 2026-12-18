#!/bin/bash
# Checks on the .tf files that a plan-time test can't make, because they are
# about what must not be there at all.
#
#   bash infra/tests/static_checks.sh [folder with the .tf files]
set -euo pipefail

dir="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

# 1. No Google load balancer and no Cloud CDN. Either would end TLS before the
#    edge and hide the visitor's handshake.
if grep -nE \
  'google_compute_(global_)?forwarding_rule|google_compute_(region_)?backend_(service|bucket)|google_compute_(region_)?url_map|google_compute_(region_)?target_[a-z_]*prox(y|ies)|google_compute_(managed_)?ssl_certificate|google_compute_(region_)?network_endpoint_group|enable_cdn' \
  "$dir"/*.tf; then
  fail "infra must not put a load balancer or CDN in front of the edge VM"
fi

# 2. Every IAM grant in the root, by resource address. A new grant fails here
#    until it is added to this list, so nobody widens what the VM or the deploy
#    workflow can do without a reviewer seeing it named.
allowed="google_compute_instance_iam_member.deploy_logs_in
google_iap_tunnel_instance_iam_member.deploy_tunnels
google_project_iam_member.deploy_lookup
google_service_account_iam_member.deploy_uses_edge
google_service_account_iam_member.github_is_datasets
google_service_account_iam_member.github_is_deploy
google_service_account_iam_member.github_is_trackers
google_storage_bucket_iam_member.datasets_writes_geo
google_storage_bucket_iam_member.deploy_writes_releases
google_storage_bucket_iam_member.edge_reads_assets
google_storage_bucket_iam_member.trackers_writes_snapshot"
found="$(sed -nE 's/^resource "(google_[a-z0-9_]*_iam_(member|binding|policy)|google_[a-z0-9_]*_(acl|access_control))" "([^"]+)".*/\1.\4/p' "$dir"/*.tf | sort)"
if [[ "$found" != "$allowed" ]]; then
  fail "the IAM grants are not the 11 this check allows:"
  diff <(echo "$allowed") <(echo "$found") >&2 || true
fi

# 3. Members are the 3 service accounts and the federated repo. Never a
#    person, a group, a domain or everyone.
if grep -nE '(allUsers|allAuthenticatedUsers|"(user|group|domain):)' "$dir"/*.tf; then
  fail "no grant may name a person, a group, a domain or everyone"
fi

# 4. No broad role.
if grep -nE 'roles/(owner|editor|viewer|storage\.admin|storage\.objectAdmin|compute\.admin|iam\.serviceAccountTokenCreator)"' "$dir"/*.tf; then
  fail "no broad role may be granted"
fi

# 5. Guardrail 2: nothing that records visitor addresses outside the edge's
#    own log.
#    The one google_logging_ resource allowed is an exclusion, which can
#    only take log lines away.
if grep -nE '^[[:space:]]*(log_config|enable_logging|enable_flow_logs)\b|google_logging_|google_monitoring_|google_compute_packet_mirroring' "$dir"/*.tf |
  grep -vE '(resource "|[^a-z_])google_logging_project_exclusion\b'; then
  fail "no flow log, firewall log, log sink or packet mirror may be added"
fi

# 5b. The timing servers are Cloud Run, and Cloud Run logs every request with
#     the visitor's address unless an exclusion drops it. Every service must
#     wait for that exclusion, and the exclusion must cover every revision.
if grep -qE '^resource "google_cloud_run' "$dir"/*.tf; then
  if ! grep -qE '^[[:space:]]*filter[[:space:]]*=[[:space:]]*"resource\.type=\\"cloud_run_revision\\""$' "$dir"/*.tf; then
    fail "Cloud Run needs the log exclusion with the filter resource.type=\"cloud_run_revision\""
  fi
  services="$(grep -cE '^resource "google_cloud_run(_v2)?_(service|job)"' "$dir"/*.tf | awk -F: '{n += $NF} END {print n}')"
  waits="$(grep -cE '^[[:space:]]*depends_on[[:space:]]*=.*google_logging_project_exclusion\.timing' "$dir"/*.tf | awk -F: '{n += $NF} END {print n}')"
  if ((waits < services)); then
    fail "every Cloud Run service must depend on google_logging_project_exclusion.timing"
  fi
fi

# 6. No service account key. The deploy uses Workload Identity Federation.
if grep -nE 'google_service_account_key' "$dir"/*.tf; then
  fail "no service account key may be made"
fi

# 7. The edge reads each visitor's SYN from a packet socket (edge/tcpfp).
#    That needs CAP_NET_RAW in both capability lines, and AF_PACKET in the
#    address family list if the unit ever sets one. Without either the edge
#    still serves, but the readout quietly loses tcp.
unit="$dir/files/miiror-edge.service"
for key in AmbientCapabilities CapabilityBoundingSet; do
  if ! grep -qE "^$key=(.* )?CAP_NET_RAW( .*)?$" "$unit"; then
    fail "$key in miiror-edge.service must hold CAP_NET_RAW: the SYN capture needs it"
  fi
done
if grep -qE '^RestrictAddressFamilies=' "$unit" &&
  ! grep -qE '^RestrictAddressFamilies=(.* )?AF_PACKET( .*)?$' "$unit"; then
  fail "RestrictAddressFamilies in miiror-edge.service must include AF_PACKET: the SYN capture needs it"
fi
if grep -qE '^(PrivateNetwork|PrivateUsers)=(true|yes|on|1)$' "$unit"; then
  fail "miiror-edge.service must not set PrivateNetwork or PrivateUsers: either takes the SYN capture away"
fi

# 8. The 3 accounts the workflows upload as can create objects and can't read
#    them. "gcloud storage cp" and "rsync", and gsutil, read the destination
#    first and are refused, so uploads go through tools/gcs-put.sh. The deploy
#    reaches the VM as a service account with no terminal: through IAP, with
#    its own key and no prompt.
workflows="$dir/../.github/workflows"
if [[ -d "$workflows" ]]; then
  if grep -nE '^[^#]*(gcloud[[:space:]]+(alpha[[:space:]]+|beta[[:space:]]+)?storage[[:space:]]+(cp|mv|rsync)|gsutil)\b' "$workflows"/*.yml; then
    fail "a workflow must upload with tools/gcs-put.sh: its account can't read the bucket, and gcloud storage reads before it writes"
  fi
  for f in deploy.yml geo-refresh.yml trackers.yml; do
    grep -qE 'tools/gcs-put\.sh"? ' "$workflows/$f" || fail "$f must upload with tools/gcs-put.sh"
  done
  # shellcheck disable=SC2016
  grep -qE 'gcs-put\.sh"? --sync [^ ]+ "gs://\$BUCKET/datasets/trackers/"$' "$workflows/trackers.yml" || fail "trackers.yml must upload with --sync to datasets/trackers/, closing / included: its account can list that prefix and no other"
  if grep -lE 'gcs-put\.sh"? --sync ' "$workflows"/*.yml | grep -v '/trackers\.yml$'; then
    fail "only trackers.yml may upload with --sync: no other account can list"
  fi
  grep -qE 'gcs-put\.sh"? --replace ' "$workflows/geo-refresh.yml" || fail "geo-refresh.yml writes the same names every week, so it must upload with --replace"
  if grep -qE 'gcs-put\.sh"? --replace ' "$workflows/deploy.yml"; then
    fail "deploy.yml must not upload with --replace: the deploy account can't delete"
  fi
  ssh_step="$(sed -n '/gcloud compute ssh/,/--command/p' "$workflows/deploy.yml")"
  for flag in --tunnel-through-iap --quiet --ssh-key-file --zone --project; do
    grep -qE -- "$flag( |\$)" <<<"$ssh_step" || fail "gcloud compute ssh in deploy.yml must pass $flag"
  done
  grep -qE 'ssh-keygen .*-N ""' "$workflows/deploy.yml" || fail "deploy.yml must make its own SSH key with no passphrase"
fi

if ((failures > 0)); then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "infra static checks: all passed"

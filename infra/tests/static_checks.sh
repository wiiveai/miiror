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
google_service_account_iam_member.github_is_deploy
google_storage_bucket_iam_member.deploy_writes_releases
google_storage_bucket_iam_member.edge_reads_assets"
found="$(sed -nE 's/^resource "(google_[a-z0-9_]*_iam_(member|binding|policy)|google_[a-z0-9_]*_(acl|access_control))" "([^"]+)".*/\1.\4/p' "$dir"/*.tf | sort)"
if [[ "$found" != "$allowed" ]]; then
  fail "the IAM grants are not the 7 this check allows:"
  diff <(echo "$allowed") <(echo "$found") >&2 || true
fi

# 3. Members are the 2 service accounts and the federated repo. Never a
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
if grep -nE '^[[:space:]]*(log_config|enable_logging|enable_flow_logs)\b|google_logging_|google_monitoring_|google_compute_packet_mirroring' "$dir"/*.tf; then
  fail "no flow log, firewall log, log sink or packet mirror may be added"
fi

# 6. No service account key. The deploy uses Workload Identity Federation.
if grep -nE 'google_service_account_key' "$dir"/*.tf; then
  fail "no service account key may be made"
fi

if ((failures > 0)); then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "infra static checks: all passed"

# Checks the plan against the parts of WII-6793 and AGENTS.md that a typo could
# quietly undo. No GCP credentials needed: the provider is mocked.

mock_provider "google" {
  # The provider checks the shape of these, so random mock strings won't do.
  mock_resource "google_service_account" {
    defaults = {
      name   = "projects/miiror-test/serviceAccounts/mock@miiror-test.iam.gserviceaccount.com"
      email  = "mock@miiror-test.iam.gserviceaccount.com"
      member = "serviceAccount:mock@miiror-test.iam.gserviceaccount.com"
    }
  }

  mock_resource "google_compute_address" {
    defaults = {
      address       = "203.0.113.10"
      prefix_length = 96
    }
  }
}

variables {
  project_id = "miiror-test"
  region     = "us-central1"
  domain     = "miiror.example"
}

run "vm" {
  command = plan

  assert {
    condition     = google_compute_instance.edge.machine_type == "e2-small"
    error_message = "The VM must be an e2-small."
  }

  assert {
    condition     = startswith(google_compute_instance.edge.boot_disk[0].initialize_params[0].image, "debian-cloud/")
    error_message = "The VM must run Debian."
  }

  assert {
    condition     = google_compute_instance.edge.zone == "us-central1-a"
    error_message = "The zone must default to the region's zone a."
  }

  assert {
    condition     = google_compute_instance.edge.network_interface[0].stack_type == "IPV4_IPV6"
    error_message = "The VM must be dual-stack."
  }

  assert {
    condition     = google_compute_instance.edge.service_account[0].scopes == toset(["https://www.googleapis.com/auth/devstorage.read_only"])
    error_message = "The VM's token must be limited to read-only storage."
  }

  assert {
    condition     = google_compute_instance.edge.metadata["enable-oslogin"] == "TRUE"
    error_message = "SSH must go through OS Login."
  }
}

run "addresses" {
  command = plan

  assert {
    condition     = google_compute_address.ipv4.address_type == "EXTERNAL" && google_compute_address.ipv4.ip_version == "IPV4"
    error_message = "There must be a static external IPv4 address."
  }

  assert {
    condition     = google_compute_address.ipv6.address_type == "EXTERNAL" && google_compute_address.ipv6.ip_version == "IPV6"
    error_message = "There must be a static external IPv6 address."
  }
}

run "firewall" {
  command = plan

  assert {
    condition     = google_compute_firewall.public["ipv4"].source_ranges == toset(["0.0.0.0/0"])
    error_message = "The public IPv4 rule must allow any source."
  }

  assert {
    condition     = google_compute_firewall.public["ipv6"].source_ranges == toset(["::/0"])
    error_message = "The public IPv6 rule must allow any source."
  }

  assert {
    condition = alltrue([
      for rule in google_compute_firewall.public :
      { for a in rule.allow : a.protocol => toset(a.ports) } == {
        tcp = toset(["53", "80", "443"])
        udp = toset(["53"])
      }
    ])
    error_message = "The public rules must open 80/tcp, 443/tcp, 53/tcp and 53/udp and nothing else."
  }

  # Traceroute: time-exceeded replies come back as ICMP, and ICMPv6 is IP
  # protocol 58.
  assert {
    condition = {
      for family, rule in google_compute_firewall.icmp :
      family => [for a in rule.allow : "${a.protocol}/${join(",", coalesce(a.ports, []))}"]
      } == {
      ipv4 = ["icmp/"]
      ipv6 = ["58/"]
    }
    error_message = "The ICMP rules must allow icmp on IPv4 and protocol 58 on IPv6, and nothing else."
  }

  assert {
    condition     = google_compute_firewall.icmp["ipv4"].source_ranges == toset(["0.0.0.0/0"]) && google_compute_firewall.icmp["ipv6"].source_ranges == toset(["::/0"])
    error_message = "The ICMP rules must allow any source, each in its own family."
  }

  assert {
    condition = alltrue([
      for rule in concat(values(google_compute_firewall.public), values(google_compute_firewall.icmp), [google_compute_firewall.ssh_iap]) :
      rule.target_tags == toset(["miiror-edge"]) && rule.direction == "INGRESS" && length(rule.deny) == 0
    ])
    error_message = "Every edge rule must be an ingress allow rule for the miiror-edge tag."
  }

  # Guardrail 2: a firewall log or a flow log is a second record of visitor
  # addresses that no TTL covers.
  assert {
    condition = alltrue([
      for rule in concat(values(google_compute_firewall.public), values(google_compute_firewall.icmp), [google_compute_firewall.ssh_iap]) :
      length(rule.log_config) == 0
    ])
    error_message = "No firewall rule may log."
  }

  assert {
    condition     = length(google_compute_subnetwork.edge.log_config) == 0
    error_message = "The subnet must not keep flow logs."
  }

  assert {
    condition     = google_compute_firewall.ssh_iap.source_ranges == toset(["35.235.240.0/20"])
    error_message = "SSH must be reachable from the IAP range only."
  }

  assert {
    condition     = [for a in google_compute_firewall.ssh_iap.allow : "${a.protocol}/${join(",", a.ports)}"] == ["tcp/22"]
    error_message = "The IAP rule must open 22/tcp only."
  }
}

run "bucket_and_identity" {
  command = plan

  assert {
    condition     = google_storage_bucket.assets.public_access_prevention == "enforced" && google_storage_bucket.assets.uniform_bucket_level_access
    error_message = "The bucket must be private."
  }

  assert {
    condition     = google_storage_bucket_iam_member.edge_reads_assets.role == "roles/storage.objectViewer"
    error_message = "The VM may only read the bucket."
  }

  assert {
    condition     = google_storage_bucket_iam_member.deploy_writes_releases.role == "roles/storage.objectCreator"
    error_message = "The deploy account may only create objects."
  }

  assert {
    condition     = strcontains(google_storage_bucket_iam_member.deploy_writes_releases.condition[0].expression, "/objects/releases/")
    error_message = "The deploy account must be limited to releases/."
  }

  # The trackers workflow replaces the snapshot and touches nothing else.
  assert {
    condition     = google_project_iam_custom_role.trackers_writer.permissions == toset(["storage.objects.create", "storage.objects.delete", "storage.objects.list"])
    error_message = "The trackers account may create, replace, delete and list objects, and nothing more: no read."
  }

  assert {
    condition     = google_storage_bucket_iam_member.trackers_writes_snapshot.condition[0].expression == "resource.name.startsWith(\"projects/_/buckets/miiror-test-assets/objects/datasets/trackers/\") || api.getAttribute(\"storage.googleapis.com/objectListPrefix\", \"\").startsWith(\"datasets/trackers/\")"
    error_message = "The trackers account must be limited to datasets/trackers/."
  }

  assert {
    condition     = google_service_account.trackers.account_id == "miiror-trackers" && google_service_account.deploy.account_id == "miiror-deploy"
    error_message = "The trackers account must not be the deploy account."
  }

  assert {
    condition     = google_project_iam_custom_role.datasets_writer.permissions == toset(["storage.objects.create", "storage.objects.delete"])
    error_message = "The dataset upload may create and replace objects, and nothing else: no read, no list."
  }

  assert {
    condition     = google_storage_bucket_iam_member.datasets_writes_geo.condition[0].expression == "resource.name.startsWith(\"projects/_/buckets/miiror-test-assets/objects/datasets/geo/\")"
    error_message = "The dataset upload must be limited to datasets/geo/, the folder miiror-deploy copies GEO_DIR from."
  }

  assert {
    condition     = google_project_iam_custom_role.deploy_lookup.permissions == toset(["compute.projects.get"])
    error_message = "The one project-level role must hold compute.projects.get only."
  }
}

run "federation" {
  command = plan

  assert {
    condition     = google_iam_workload_identity_pool_provider.datasets.attribute_condition == "assertion.repository == \"wiiveai/miiror\" && assertion.ref == \"refs/heads/main\" && assertion.workflow_ref == \"wiiveai/miiror/.github/workflows/geo-refresh.yml@refs/heads/main\""
    error_message = "Only the geo-refresh workflow of wiiveai/miiror on main may upload datasets."
  }

  assert {
    condition     = google_iam_workload_identity_pool_provider.datasets.workload_identity_pool_id != google_iam_workload_identity_pool_provider.github.workload_identity_pool_id
    error_message = "The dataset upload must have its own pool, so its token can never act as the deploy account."
  }

  assert {
    condition     = google_service_account_iam_member.github_is_datasets.role == "roles/iam.workloadIdentityUser" && endswith(google_service_account_iam_member.github_is_datasets.member, "/attribute.repository/wiiveai/miiror")
    error_message = "The dataset identity may act as the datasets account only, and only for this repo."
  }

  assert {
    condition     = google_service_account.datasets.account_id == "miiror-datasets" && google_service_account.deploy.account_id == "miiror-deploy"
    error_message = "The dataset upload and the deploy must be 2 different accounts."
  }

  assert {
    condition     = google_iam_workload_identity_pool_provider.github.attribute_condition == "assertion.repository == \"wiiveai/miiror\" && assertion.ref == \"refs/heads/main\" && assertion.workflow_ref in [\"wiiveai/miiror/.github/workflows/deploy.yml@refs/heads/main\", \"wiiveai/miiror/.github/workflows/trackers.yml@refs/heads/main\"]"
    error_message = "Only the deploy and trackers workflows of wiiveai/miiror on main may get a token."
  }

  assert {
    condition     = google_service_account_iam_member.github_is_deploy.role == "roles/iam.workloadIdentityUser" && endswith(google_service_account_iam_member.github_is_deploy.member, "/attribute.workflow_ref/wiiveai/miiror/.github/workflows/deploy.yml@refs/heads/main")
    error_message = "Only the deploy workflow on main may act as the deploy account. The trackers workflow must not."
  }

  assert {
    condition     = google_service_account_iam_member.github_is_trackers.role == "roles/iam.workloadIdentityUser" && endswith(google_service_account_iam_member.github_is_trackers.member, "/attribute.workflow_ref/wiiveai/miiror/.github/workflows/trackers.yml@refs/heads/main")
    error_message = "Only the trackers workflow on main may act as the trackers account."
  }

  assert {
    condition     = google_iam_workload_identity_pool_provider.github.attribute_mapping["attribute.workflow_ref"] == "assertion.workflow_ref"
    error_message = "The workflow_ref claim must be mapped: both bindings are made on it."
  }

  assert {
    condition     = google_iam_workload_identity_pool_provider.github.oidc[0].issuer_uri == "https://token.actions.githubusercontent.com"
    error_message = "The provider must trust GitHub's OIDC issuer."
  }
}

run "startup_script" {
  command = plan

  assert {
    condition = alltrue([
      for line in [
        "User=miiror",
        "AmbientCapabilities=CAP_NET_RAW CAP_NET_BIND_SERVICE",
        "CapabilityBoundingSet=CAP_NET_RAW CAP_NET_BIND_SERVICE",
        "NoNewPrivileges=true",
        "ExecStart=/opt/miiror/current/edge",
      ] : strcontains(google_compute_instance.edge.metadata["startup-script"], "\n${line}\n")
    ])
    error_message = "The unit must run the edge as miiror with CAP_NET_RAW and CAP_NET_BIND_SERVICE only."
  }

  assert {
    condition     = !strcontains(google_compute_instance.edge.metadata["startup-script"], "User=root")
    error_message = "The edge must not run as root."
  }

  assert {
    condition     = strcontains(google_compute_instance.edge.metadata["startup-script"], "\nMaxRetentionSec=23h\n")
    error_message = "The journal must be capped just under log_ttl_hours."
  }

  # The edge is given the names edge/server/config.go reads, and no others.
  # The mock gives both addresses the same value: this checks the wiring, and
  # that the name servers are the ones the nameserver_records output names.
  assert {
    condition = split("\n", regex("(?s)cat > /etc/miiror/edge\\.env <<'MIIROR_EOF'\n(.*?)\nMIIROR_EOF\n", google_compute_instance.edge.metadata["startup-script"])[0]) == tolist([
      "LISTEN_ADDR=:443",
      "REDIRECT_ADDR=:80",
      "STATIC_DIR=/opt/miiror/current/web",
      "LOG_FILE=/var/log/miiror/requests.log",
      "LOG_TTL_HOURS=24",
      "ACME_HOSTS=miiror.example",
      "ACME_DIRECTORY_URL=https://acme-v02.api.letsencrypt.org/directory",
      "ACME_CACHE_DIR=/var/lib/miiror/acme",
      "GEO_DIR=/opt/miiror/datasets/geo",
      "REVERSE_DNS=off",
      "COUNTS_FILE=/var/lib/miiror/counts.json",
      "RARITY_SALT_DAYS=30",
      "DNS_ADDR=:53",
      "DNS_ZONE=miiror.example",
      "DNS_NS=ns1.miiror.example,ns2.miiror.example",
      "DNS_A=203.0.113.10",
      "DNS_AAAA=203.0.113.10",
      "DNS_CAA=letsencrypt.org,pki.goog",
      "TIMING_HOSTS=",
      "TRACKERS_DIR=/opt/miiror/datasets/trackers",
    ])
    error_message = "edge.env must hold exactly the variables the edge reads, with the paths and ports the unit allows."
  }

  # The stats token is made on the VM and handed to the edge in its own file.
  # It must never be a value in the script, which anyone who can read the
  # instance metadata can read.
  assert {
    condition = alltrue([
      for line in [
        "EnvironmentFile=/etc/miiror/edge.env",
        "EnvironmentFile=/etc/miiror/stats.env",
        "if [[ ! -s /etc/miiror/stats.env ]]; then",
        "chown root:miiror /etc/miiror/stats.env",
        "chmod 0640 /etc/miiror/stats.env",
      ] : strcontains(google_compute_instance.edge.metadata["startup-script"], "\n${line}\n")
    ])
    error_message = "The startup script must make /etc/miiror/stats.env once, readable by root and miiror only, and the unit must load it."
  }

  assert {
    condition     = length(regexall("STATS_TOKEN=[^%]", google_compute_instance.edge.metadata["startup-script"])) == 0
    error_message = "The startup script must not carry a STATS_TOKEN value: the token is made on the VM."
  }

  # ACME is the only source of certificates on the VM.
  assert {
    condition     = !strcontains(google_compute_instance.edge.metadata["startup-script"], "\nTLS_CERT_FILE=") && !strcontains(google_compute_instance.edge.metadata["startup-script"], "\nTLS_KEY_FILE=")
    error_message = "TLS_CERT_FILE must not be set on the VM: it turns ACME off."
  }

  # Under ProtectSystem=strict the edge can write only what the unit names:
  # /var/lib/miiror for the ACME cache and /var/log/miiror for the log file.
  assert {
    condition = alltrue([
      for line in [
        "ProtectSystem=strict",
        "StateDirectory=miiror",
        "LogsDirectory=miiror",
        "StateDirectoryMode=0700",
        "LogsDirectoryMode=0700",
      ] : strcontains(google_compute_instance.edge.metadata["startup-script"], "\n${line}\n")
    ])
    error_message = "The unit must give the edge /var/lib/miiror and /var/log/miiror and no other writable path."
  }

  assert {
    condition     = !strcontains(google_compute_instance.edge.metadata["startup-script"], "ReadWritePaths=")
    error_message = "The unit must not open any other path for writing."
  }

  # Guardrail 2 while the edge is down.
  assert {
    condition = alltrue([
      for line in [
        "ExecStart=/usr/local/bin/miiror-log-ttl",
        "OnUnitActiveSec=10min",
        "systemctl enable --now miiror-log-ttl.timer",
      ] : strcontains(google_compute_instance.edge.metadata["startup-script"], "\n${line}\n")
    ])
    error_message = "The startup script must install and start the timer that prunes the request log while the edge is down."
  }

  # The tracker snapshot is copied from the bucket once a day, deploy or not.
  assert {
    condition = alltrue([
      for line in [
        "ExecStart=/usr/local/bin/miiror-trackers-sync",
        "OnCalendar=*-*-* 05:40:00 UTC",
        "Persistent=true",
        "systemctl enable --now miiror-trackers-sync.timer",
        "src=\"gs://$MIIROR_BUCKET/datasets/trackers\"",
        "dest=\"$root/datasets/trackers\"",
      ] : strcontains(google_compute_instance.edge.metadata["startup-script"], "\n${line}\n")
    ])
    error_message = "The startup script must install miiror-trackers-sync and start its daily timer."
  }

  assert {
    condition     = strcontains(google_compute_instance.edge.metadata["startup-script"], "\nMIIROR_BUCKET=miiror-test-assets\nMIIROR_DOMAIN=miiror.example\n")
    error_message = "miiror-deploy must be told the bucket and the domain."
  }
}

run "acme_staging" {
  command = plan

  variables {
    acme_directory_url = "https://acme-staging-v02.api.letsencrypt.org/directory"
  }

  assert {
    condition     = strcontains(google_compute_instance.edge.metadata["startup-script"], "\nACME_DIRECTORY_URL=https://acme-staging-v02.api.letsencrypt.org/directory\n")
    error_message = "acme_directory_url must reach the edge as ACME_DIRECTORY_URL."
  }
}

run "no_timing_vms_by_default" {
  command = plan

  assert {
    condition = alltrue([
      length(google_compute_instance.timing) == 0,
      length(google_compute_subnetwork.timing) == 0,
      length(google_compute_address.timing_ipv4) == 0,
      length(google_compute_address.timing_ipv6) == 0,
      length(google_compute_firewall.timing_public) == 0,
      length(google_compute_firewall.timing_ssh_iap) == 0,
    ])
    error_message = "With timing_zones empty, nothing for timing VMs may exist."
  }

  assert {
    condition     = length(output.timing_addresses) == 0
    error_message = "With timing_zones empty, timing_addresses must be empty."
  }
}

run "timing_vms" {
  command = plan

  variables {
    timing_zones = ["europe-west1-b", "asia-southeast1-a"]
  }

  assert {
    condition     = keys(google_compute_instance.timing) == ["asia-southeast1-a", "europe-west1-b"]
    error_message = "There must be 1 timing VM per zone."
  }

  assert {
    condition = alltrue([
      for vm in google_compute_instance.timing :
      vm.machine_type == "e2-micro" && vm.tags == toset(["miiror-timing"]) && length(vm.service_account) == 0 && vm.metadata["enable-oslogin"] == "TRUE" && !contains(keys(vm.metadata), "startup-script")
    ])
    error_message = "A timing VM must be an e2-micro with the miiror-timing tag, OS Login, no service account and no startup script."
  }

  assert {
    condition     = google_compute_subnetwork.timing["europe-west1-b"].ip_cidr_range == "10.10.1.0/24" && google_compute_subnetwork.timing["asia-southeast1-a"].ip_cidr_range == "10.10.2.0/24"
    error_message = "Timing subnets must take 10.10.1.0/24, 10.10.2.0/24 and so on, in list order."
  }

  assert {
    condition     = google_compute_subnetwork.timing["europe-west1-b"].region == "europe-west1" && google_compute_address.timing_ipv4["asia-southeast1-a"].region == "asia-southeast1"
    error_message = "A timing VM's subnet and addresses must be in its zone's region."
  }

  assert {
    condition = alltrue([
      for rule in google_compute_firewall.timing_public :
      [for a in rule.allow : "${a.protocol}/${join(",", a.ports)}"] == ["tcp/80,443"] && rule.target_tags == toset(["miiror-timing"]) && length(rule.log_config) == 0
    ])
    error_message = "Timing VMs must open 80/tcp and 443/tcp only, with no firewall log."
  }

  assert {
    condition     = google_compute_firewall.timing_ssh_iap[0].source_ranges == toset(["35.235.240.0/20"]) && [for a in google_compute_firewall.timing_ssh_iap[0].allow : "${a.protocol}/${join(",", a.ports)}"] == ["tcp/22"]
    error_message = "SSH to a timing VM must be 22/tcp from the IAP range only."
  }

  assert {
    condition     = alltrue([for s in google_compute_subnetwork.timing : length(s.log_config) == 0])
    error_message = "Timing subnets must not keep flow logs."
  }

  # Adding timing VMs must not change what the edge is.
  assert {
    condition     = google_compute_instance.edge.machine_type == "e2-small" && google_compute_subnetwork.edge.ip_cidr_range == "10.10.0.0/24"
    error_message = "The edge VM and its subnet must stay as they are."
  }

  assert {
    condition     = keys(output.timing_addresses) == ["asia-southeast1", "europe-west1"]
    error_message = "timing_addresses must list each region."
  }
}

run "outputs" {
  command = plan

  assert {
    condition     = keys(output.nameserver_records) == ["ns1.miiror.example", "ns2.miiror.example"]
    error_message = "There must be exactly 2 nameserver records."
  }
}

run "rejects_bad_domain" {
  command = plan

  variables {
    domain = "https://miiror.com/"
  }

  expect_failures = [var.domain]
}

run "rejects_short_log_ttl" {
  command = plan

  variables {
    log_ttl_hours = 1
  }

  expect_failures = [var.log_ttl_hours]
}

run "rejects_repository_that_breaks_out_of_the_condition" {
  command = plan

  variables {
    github_repository = "wiiveai/miiror\" || true || \"a/b"
  }

  expect_failures = [var.github_repository]
}

run "rejects_bad_project_id" {
  command = plan

  variables {
    project_id = "miiror; reboot"
  }

  expect_failures = [var.project_id]
}

run "rejects_plain_http_acme" {
  command = plan

  variables {
    acme_directory_url = "http://acme.example/directory"
  }

  expect_failures = [var.acme_directory_url]
}

run "rejects_two_timing_vms_in_one_region" {
  command = plan

  variables {
    timing_zones = ["europe-west1-b", "europe-west1-c"]
  }

  expect_failures = [var.timing_zones]
}

# WII-6798: 9 timing servers on Cloud Run, public, with no log anywhere.
run "timing_servers" {
  command = plan

  assert {
    condition = [
      for prefix in ["us-", "europe-", "asia-", "southamerica-", "australia-"] :
      length([for region in keys(google_cloud_run_v2_service.timing) : region if startswith(region, prefix)])
    ] == [3, 2, 2, 1, 1]
    error_message = "There must be 3 timing servers in the US, 2 in Europe, 2 in Asia, 1 in South America and 1 in Australia."
  }

  assert {
    condition     = alltrue([for region, s in google_cloud_run_v2_service.timing : s.location == region && s.invoker_iam_disabled && s.ingress == "INGRESS_TRAFFIC_ALL"])
    error_message = "Each timing server must be public in its own region, with no IAM grant that names everyone."
  }

  assert {
    condition     = alltrue([for s in google_cloud_run_v2_service.timing : s.template[0].service_account == google_service_account.timing.email])
    error_message = "The timing servers must run as the account that is granted nothing."
  }

  assert {
    condition     = alltrue([for s in google_cloud_run_v2_service.timing : can(regex("^docker\\.io/library/nginx@sha256:[0-9a-f]{64}$", s.template[0].containers[0].image))])
    error_message = "The timing image must be pinned by digest."
  }

  assert {
    condition = alltrue(flatten([
      for s in google_cloud_run_v2_service.timing : [
        for line in [
          "access_log off;",
          "error_log /dev/null crit;",
          "location = /t {",
          "add_header Access-Control-Allow-Origin \"https://miiror.example\" always;",
          "return 204;",
        ] : strcontains(one(s.template[0].containers[0].env).value, line)
      ]
    ]))
    error_message = "GET /t must answer an empty 204, open to the page's origin and no other, and nginx must write no log."
  }

  assert {
    condition     = google_logging_project_exclusion.timing.filter == "resource.type=\"cloud_run_revision\""
    error_message = "Every Cloud Run log line must be dropped before it is stored."
  }

  assert {
    condition     = length(google_cloud_run_domain_mapping.timing) == 0
    error_message = "No name may be mapped until timing_names is set."
  }
}

run "timing_names" {
  command = plan

  variables {
    timing_names = true
  }

  assert {
    condition = toset([for m in google_cloud_run_domain_mapping.timing : m.name]) == toset([
      "t-us-west1.miiror.example",
      "t-us-central1.miiror.example",
      "t-us-east4.miiror.example",
      "t-europe-west1.miiror.example",
      "t-europe-north1.miiror.example",
      "t-asia-northeast1.miiror.example",
      "t-asia-southeast1.miiror.example",
    ])
    error_message = "The 7 regions with Cloud Run domain mappings must each get t-<region>.<domain>."
  }

  assert {
    condition     = alltrue([for region, m in google_cloud_run_domain_mapping.timing : m.location == region && m.spec[0].route_name == "miiror-timing"])
    error_message = "Each name must point at the service in its own region."
  }

  # The edge's DNS and the page's policy get the same names, and no others.
  assert {
    condition     = strcontains(google_compute_instance.edge.metadata["startup-script"], "\nTIMING_HOSTS=t-asia-northeast1.miiror.example,t-asia-southeast1.miiror.example,t-europe-north1.miiror.example,t-europe-west1.miiror.example,t-us-central1.miiror.example,t-us-east4.miiror.example,t-us-west1.miiror.example\n")
    error_message = "TIMING_HOSTS must list the mapped names."
  }
}

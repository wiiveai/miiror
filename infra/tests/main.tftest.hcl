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

  assert {
    condition     = google_project_iam_custom_role.deploy_lookup.permissions == toset(["compute.projects.get"])
    error_message = "The one project-level role must hold compute.projects.get only."
  }
}

run "federation" {
  command = plan

  assert {
    condition     = google_iam_workload_identity_pool_provider.github.attribute_condition == "assertion.repository == \"wiiveai/miiror\" && assertion.ref == \"refs/heads/main\""
    error_message = "Only wiiveai/miiror on main may deploy."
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

  assert {
    condition     = strcontains(google_compute_instance.edge.metadata["startup-script"], "\nMIIROR_DOMAIN=miiror.example\n") && strcontains(google_compute_instance.edge.metadata["startup-script"], "\nMIIROR_LOG_TTL_HOURS=24\n")
    error_message = "The edge must be told its domain and log TTL."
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

# Extra tiny VMs in other regions, so the page can time a visitor from more
# than one place. var.timing_zones is empty by default, and then nothing in
# this file exists: no VM, no address, no subnet, no firewall rule.
#
# To add a second and third VM later, set for example
#   timing_zones = ["europe-west1-b", "asia-southeast1-a"]
#
# This file makes the machines and their addresses only. What runs on them is
# a later ticket. Until then they have no startup script and nothing listens.
# The same rules hold as for the edge: no load balancer, no CDN, no flow logs,
# no firewall logs, no logging agent. They have no service account at all, so
# they can read no bucket and call no Google API.

locals {
  # zone => its place in the list, which picks the subnet: 10.10.1.0/24,
  # 10.10.2.0/24 and so on. The edge has 10.10.0.0/24.
  timing = { for i, zone in var.timing_zones : zone => {
    region = regex("^(.+)-[a-z]$", zone)[0]
    cidr   = cidrsubnet("10.10.0.0/16", 8, i + 1)
  } }

  timing_families = length(var.timing_zones) == 0 ? {} : {
    ipv4 = "0.0.0.0/0"
    ipv6 = "::/0"
  }
}

resource "google_compute_subnetwork" "timing" {
  for_each = local.timing

  name             = "miiror-timing-${each.value.region}"
  network          = google_compute_network.edge.id
  region           = each.value.region
  ip_cidr_range    = each.value.cidr
  stack_type       = "IPV4_IPV6"
  ipv6_access_type = "EXTERNAL"
}

resource "google_compute_address" "timing_ipv4" {
  for_each = local.timing

  name         = "miiror-timing-${each.value.region}-ipv4"
  region       = each.value.region
  address_type = "EXTERNAL"
  ip_version   = "IPV4"
  network_tier = "PREMIUM"

  depends_on = [google_project_service.enabled]
}

resource "google_compute_address" "timing_ipv6" {
  for_each = local.timing

  name               = "miiror-timing-${each.value.region}-ipv6"
  region             = each.value.region
  address_type       = "EXTERNAL"
  ip_version         = "IPV6"
  ipv6_endpoint_type = "VM"
  network_tier       = "PREMIUM"
  subnetwork         = google_compute_subnetwork.timing[each.key].id
}

resource "google_compute_instance" "timing" {
  for_each = local.timing

  name         = "miiror-timing-${each.value.region}"
  machine_type = "e2-micro"
  zone         = each.key
  tags         = ["miiror-timing"]

  allow_stopping_for_update = true

  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = 10
      type  = "pd-balanced"
    }
  }

  network_interface {
    subnetwork = google_compute_subnetwork.timing[each.key].id
    stack_type = "IPV4_IPV6"

    access_config {
      nat_ip       = google_compute_address.timing_ipv4[each.key].address
      network_tier = "PREMIUM"
    }

    ipv6_access_config {
      external_ipv6               = google_compute_address.timing_ipv6[each.key].address
      external_ipv6_prefix_length = google_compute_address.timing_ipv6[each.key].prefix_length
      network_tier                = "PREMIUM"
    }
  }

  # No service_account block: the VM has no Google identity.

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  metadata = {
    enable-oslogin         = "TRUE"
    block-project-ssh-keys = "TRUE"
    serial-port-enable     = "FALSE"
  }
}

# The browser can only time a host it can reach over HTTPS, and a certificate
# needs port 80 or 443 for the ACME challenge. Nothing else is open: no DNS,
# no ICMP.
resource "google_compute_firewall" "timing_public" {
  for_each = local.timing_families

  name          = "miiror-timing-public-${each.key}"
  network       = google_compute_network.edge.id
  direction     = "INGRESS"
  source_ranges = [each.value]
  target_tags   = ["miiror-timing"]

  allow {
    protocol = "tcp"
    ports    = ["80", "443"]
  }
}

resource "google_compute_firewall" "timing_ssh_iap" {
  count = length(var.timing_zones) == 0 ? 0 : 1

  name          = "miiror-timing-ssh-iap"
  network       = google_compute_network.edge.id
  direction     = "INGRESS"
  source_ranges = [local.iap_range]
  target_tags   = ["miiror-timing"]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

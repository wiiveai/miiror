# One VPC, one dual-stack subnet, one VM with its own public addresses.
#
# There is no load balancer and no Cloud CDN here, and there must never be one:
# either would end TLS before the edge and hide the visitor's handshake, which
# is one of the signals the page shows. CI fails if one is added.
#
# Flow logs and firewall logs stay off. They would be a second record of
# visitor addresses that the edge's log TTL does not cover.

resource "google_compute_network" "edge" {
  name                    = "miiror"
  auto_create_subnetworks = false

  depends_on = [google_project_service.enabled]
}

resource "google_compute_subnetwork" "edge" {
  name             = "miiror-edge"
  network          = google_compute_network.edge.id
  region           = var.region
  ip_cidr_range    = "10.10.0.0/24"
  stack_type       = "IPV4_IPV6"
  ipv6_access_type = "EXTERNAL"
}

resource "google_compute_address" "ipv4" {
  name         = "miiror-edge-ipv4"
  region       = var.region
  address_type = "EXTERNAL"
  ip_version   = "IPV4"
  network_tier = "PREMIUM"

  depends_on = [google_project_service.enabled]
}

# GCP reserves a /96 for a VM. The VM answers on the first address in it.
resource "google_compute_address" "ipv6" {
  name               = "miiror-edge-ipv6"
  region             = var.region
  address_type       = "EXTERNAL"
  ip_version         = "IPV6"
  ipv6_endpoint_type = "VM"
  network_tier       = "PREMIUM"
  subnetwork         = google_compute_subnetwork.edge.id
}

# A GCP firewall rule holds IPv4 or IPv6 ranges, not both, so each public rule
# exists twice.
resource "google_compute_firewall" "public" {
  for_each = {
    ipv4 = "0.0.0.0/0"
    ipv6 = "::/0"
  }

  name          = "miiror-edge-public-${each.key}"
  network       = google_compute_network.edge.id
  direction     = "INGRESS"
  source_ranges = [each.value]
  target_tags   = ["miiror-edge"]

  allow {
    protocol = "tcp"
    ports    = ["53", "80", "443"]
  }

  allow {
    protocol = "udp"
    ports    = ["53"]
  }
}

resource "google_compute_firewall" "ssh_iap" {
  name          = "miiror-edge-ssh-iap"
  network       = google_compute_network.edge.id
  direction     = "INGRESS"
  source_ranges = [local.iap_range]
  target_tags   = ["miiror-edge"]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

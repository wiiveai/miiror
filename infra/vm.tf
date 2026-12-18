resource "google_compute_instance" "edge" {
  name         = "miiror-edge"
  machine_type = "e2-small"
  zone         = local.zone
  tags         = ["miiror-edge"]

  allow_stopping_for_update = true

  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = 20
      type  = "pd-balanced"
    }
  }

  network_interface {
    subnetwork = google_compute_subnetwork.edge.id
    stack_type = "IPV4_IPV6"

    access_config {
      nat_ip       = google_compute_address.ipv4.address
      network_tier = "PREMIUM"
    }

    ipv6_access_config {
      external_ipv6               = google_compute_address.ipv6.address
      external_ipv6_prefix_length = google_compute_address.ipv6.prefix_length
      network_tier                = "PREMIUM"
    }
  }

  service_account {
    email = google_service_account.edge.email
    # The scope is a second limit under the IAM grant: storage, read-only.
    scopes = ["https://www.googleapis.com/auth/devstorage.read_only"]
  }

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  # Set through metadata, not metadata_startup_script, so that a change to the
  # script updates the VM in place and does not replace it.
  metadata = {
    enable-oslogin         = "TRUE"
    block-project-ssh-keys = "TRUE"
    serial-port-enable     = "FALSE"

    startup-script = templatefile("${path.module}/files/startup.sh.tftpl", {
      bucket               = google_storage_bucket.assets.name
      domain               = var.domain
      ipv4                 = google_compute_address.ipv4.address
      ipv6                 = google_compute_address.ipv6.address
      log_ttl_hours        = var.log_ttl_hours
      acme_directory_url   = var.acme_directory_url
      timing_hosts         = join(",", local.timing_hosts)
      unit_file            = file("${path.module}/files/miiror-edge.service")
      deploy_script        = file("${path.module}/files/miiror-deploy.sh")
      log_ttl_script       = file("${path.module}/files/miiror-log-ttl.sh")
      trackers_sync_script = file("${path.module}/files/miiror-trackers-sync.sh")
      journald_dropin = templatefile("${path.module}/files/journald.conf.tftpl", {
        # Journal files rotate hourly and a file is dropped once it is older
        # than the limit, so the limit is the TTL less that one hour.
        retention_hours = var.log_ttl_hours - 1
      })
    })
  }
}

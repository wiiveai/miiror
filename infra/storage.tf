# Private bucket for the licensed fonts, the datasets and the release builds.
# Nothing in it is public: the VM copies what it needs at deploy time.
resource "google_storage_bucket" "assets" {
  name     = "${var.project_id}-assets"
  location = var.region

  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  lifecycle_rule {
    condition {
      age            = 30
      matches_prefix = [local.releases_prefix]
    }
    action {
      type = "Delete"
    }
  }

  depends_on = [google_project_service.enabled]
}

# The VM's identity. It holds one grant: read objects in the bucket above.
# No project role, no logging, no monitoring.
resource "google_service_account" "edge" {
  account_id   = "miiror-edge"
  display_name = "miiror edge VM"

  depends_on = [google_project_service.enabled]
}

resource "google_storage_bucket_iam_member" "edge_reads_assets" {
  bucket = google_storage_bucket.assets.name
  role   = "roles/storage.objectViewer"
  member = google_service_account.edge.member
}

# The geo-refresh workflow uploads the files edge/geo reads to datasets/geo/.
# It gets its own pool, provider and service account, so nothing here widens
# what the deploy identity in deploy.tf can do, and a token for this workflow
# can never act as the deploy account: that account trusts the other pool.

resource "google_iam_workload_identity_pool" "datasets" {
  workload_identity_pool_id = "github-datasets"
  display_name              = "GitHub Actions datasets"

  depends_on = [google_project_service.enabled]
}

resource "google_iam_workload_identity_pool_provider" "datasets" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.datasets.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-oidc"
  display_name                       = "GitHub OIDC"

  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.repository" = "assertion.repository"
    "attribute.ref"        = "assertion.ref"
  }

  # Only the geo-refresh workflow, as it stands on this repo's main branch.
  attribute_condition = join(" && ", [
    "assertion.repository == \"${var.github_repository}\"",
    "assertion.ref == \"refs/heads/main\"",
    "assertion.workflow_ref == \"${var.github_repository}/${var.geo_refresh_workflow}@refs/heads/main\"",
  ])

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account" "datasets" {
  account_id   = "miiror-datasets"
  display_name = "miiror dataset upload from GitHub Actions"

  depends_on = [google_project_service.enabled]
}

resource "google_service_account_iam_member" "github_is_datasets" {
  service_account_id = google_service_account.datasets.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.datasets.name}/attribute.repository/${var.github_repository}"
}

# Write and replace, nothing else. Each refresh writes the same file names, and
# replacing an object needs delete as well as create. It cannot read or list.
resource "google_project_iam_custom_role" "datasets_writer" {
  role_id     = "miirorDatasetsWriter"
  title       = "miiror datasets writer"
  description = "Lets the geo-refresh workflow write and replace the files under datasets/geo/."
  permissions = ["storage.objects.create", "storage.objects.delete"]

  depends_on = [google_project_service.enabled]
}

# Only under datasets/geo/. It cannot touch a release, a font or the tracker
# snapshot.
resource "google_storage_bucket_iam_member" "datasets_writes_geo" {
  bucket = google_storage_bucket.assets.name
  role   = google_project_iam_custom_role.datasets_writer.id
  member = google_service_account.datasets.member

  condition {
    title      = "datasets-geo-only"
    expression = "resource.name.startsWith(\"projects/_/buckets/${google_storage_bucket.assets.name}/objects/${local.geo_prefix}\")"
  }
}

locals {
  zone = coalesce(var.zone, "${var.region}-a")

  # Google's fixed range for IAP TCP forwarding. SSH is allowed from here only.
  iap_range = "35.235.240.0/20"

  # Paths inside the bucket.
  #   fonts/     licensed font files, uploaded by hand
  #   datasets/  the location database and the tracker snapshot, written by jobs
  #   releases/  edge binary and web build per commit, written by the deploy workflow
  releases_prefix = "releases/"
  trackers_prefix = "datasets/trackers/"

  # What GitHub puts in a token's workflow_ref claim for each workflow that
  # may get a Google token, as it stands on main.
  deploy_workflow_ref   = "${var.github_repository}/${var.deploy_workflow}@refs/heads/main"
  trackers_workflow_ref = "${var.github_repository}/${var.trackers_workflow}@refs/heads/main"

  # Where the geo-refresh workflow uploads. miiror-deploy copies datasets/ to
  # /opt/miiror/datasets, and the edge reads GEO_DIR=/opt/miiror/datasets/geo.
  geo_prefix = "datasets/geo/"

  services = [
    "cloudresourcemanager.googleapis.com",
    "compute.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "iap.googleapis.com",
    "oslogin.googleapis.com",
    "run.googleapis.com",
    "storage.googleapis.com",
    "sts.googleapis.com",
  ]
}

resource "google_project_service" "enabled" {
  for_each = toset(local.services)

  service            = each.value
  disable_on_destroy = false
}

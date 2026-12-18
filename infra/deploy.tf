# GitHub Actions deploys with a short-lived token from Workload Identity
# Federation. There is no service account key anywhere.

resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"

  depends_on = [google_project_service.enabled]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-oidc"
  display_name                       = "GitHub OIDC"

  attribute_mapping = {
    "google.subject"         = "assertion.sub"
    "attribute.repository"   = "assertion.repository"
    "attribute.ref"          = "assertion.ref"
    "attribute.workflow_ref" = "assertion.workflow_ref"
  }

  # Only 2 workflows, as they stand on this repo's main branch, get a token:
  # deploy and trackers. A pull request or a fork does not, and nor does any
  # other workflow in the repo, even one that runs on main. Each of the 2 can
  # act as its own service account and not the other's: see the bindings below.
  attribute_condition = join(" && ", [
    "assertion.repository == \"${var.github_repository}\"",
    "assertion.ref == \"refs/heads/main\"",
    "assertion.workflow_ref in [\"${local.deploy_workflow_ref}\", \"${local.trackers_workflow_ref}\"]",
  ])

  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account" "deploy" {
  account_id   = "miiror-deploy"
  display_name = "miiror deploy from GitHub Actions"

  depends_on = [google_project_service.enabled]
}

resource "google_service_account_iam_member" "github_is_deploy" {
  service_account_id = google_service_account.deploy.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.workflow_ref/${local.deploy_workflow_ref}"
}

# The trackers workflow uploads the weekly snapshot behind section 05. It has
# its own account, which can't deploy, can't reach the VM, can't read an
# object and can't write anything in the bucket outside datasets/trackers/.
resource "google_service_account" "trackers" {
  account_id   = "miiror-trackers"
  display_name = "miiror tracker snapshot from GitHub Actions"

  depends_on = [google_project_service.enabled]
}

resource "google_service_account_iam_member" "github_is_trackers" {
  service_account_id = google_service_account.trackers.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.workflow_ref/${local.trackers_workflow_ref}"
}

# A snapshot replaces the one before it, file by file, and a site that left
# the dataset loses its file. tools/gcs-put.sh --sync does that with 3 calls:
# create, list and delete. Writing over an object needs delete as well as
# create. roles/storage.objectUser would add get and update, which nothing
# here uses.
resource "google_project_iam_custom_role" "trackers_writer" {
  role_id     = "miirorTrackersWriter"
  title       = "miiror trackers writer"
  description = "Lets the trackers workflow write, replace, list and delete the files under datasets/trackers/."
  permissions = ["storage.objects.create", "storage.objects.delete", "storage.objects.list"]

  depends_on = [google_project_service.enabled]
}

# Under datasets/trackers/ only. A list call has no object name: it is matched
# on the prefix it asks for, closing "/" included.
resource "google_storage_bucket_iam_member" "trackers_writes_snapshot" {
  bucket = google_storage_bucket.assets.name
  role   = google_project_iam_custom_role.trackers_writer.id
  member = google_service_account.trackers.member

  condition {
    title = "tracker-snapshot-only"
    expression = join(" || ", [
      "resource.name.startsWith(\"projects/_/buckets/${google_storage_bucket.assets.name}/objects/${local.trackers_prefix}\")",
      "api.getAttribute(\"storage.googleapis.com/objectListPrefix\", \"\").startsWith(\"${local.trackers_prefix}\")",
    ])
  }
}

# Upload: new objects under releases/ only. It cannot read the fonts or change
# a dataset, and it cannot read back or replace a release it wrote.
resource "google_storage_bucket_iam_member" "deploy_writes_releases" {
  bucket = google_storage_bucket.assets.name
  role   = "roles/storage.objectCreator"
  member = google_service_account.deploy.member

  condition {
    title      = "releases-only"
    expression = "resource.name.startsWith(\"projects/_/buckets/${google_storage_bucket.assets.name}/objects/${local.releases_prefix}\")"
  }
}

# Restart: SSH to this one VM through IAP, with sudo, to run miiror-deploy.
resource "google_iap_tunnel_instance_iam_member" "deploy_tunnels" {
  instance = google_compute_instance.edge.name
  zone     = google_compute_instance.edge.zone
  role     = "roles/iap.tunnelResourceAccessor"
  member   = google_service_account.deploy.member
}

resource "google_compute_instance_iam_member" "deploy_logs_in" {
  instance_name = google_compute_instance.edge.name
  zone          = google_compute_instance.edge.zone
  role          = "roles/compute.osAdminLogin"
  member        = google_service_account.deploy.member
}

# OS Login asks for this before it lets anyone on to a VM that runs as a
# service account.
resource "google_service_account_iam_member" "deploy_uses_edge" {
  service_account_id = google_service_account.edge.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.deploy.member
}

# gcloud compute ssh reads the project's metadata before it connects, and a
# grant on the VM can't carry a project permission, so this one is on the
# project. The rest of what it calls is covered above: compute.instances.get
# comes with osAdminLogin on the VM, the zone is passed with --zone so no
# compute.zones.get, and the VM has enable-oslogin set, so the key goes to the
# deploy account's own OS Login profile and no compute.instances.setMetadata
# or compute.projects.setCommonInstanceMetadata is asked for.
resource "google_project_iam_custom_role" "deploy_lookup" {
  role_id     = "miirorDeployLookup"
  title       = "miiror deploy lookup"
  description = "Lets the deploy workflow read project metadata for gcloud compute ssh."
  permissions = ["compute.projects.get"]

  depends_on = [google_project_service.enabled]
}

resource "google_project_iam_member" "deploy_lookup" {
  project = var.project_id
  role    = google_project_iam_custom_role.deploy_lookup.id
  member  = google_service_account.deploy.member
}

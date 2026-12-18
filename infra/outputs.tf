output "ipv4" {
  description = "The edge's static IPv4 address."
  value       = google_compute_address.ipv4.address
}

output "ipv6" {
  description = "The edge's static IPv6 address."
  value       = google_compute_address.ipv6.address
}

output "nameserver_records" {
  description = "The 2 nameserver (glue) records to set at the registrar."
  value = {
    for ns in ["ns1.${var.domain}", "ns2.${var.domain}"] : ns => {
      ipv4 = google_compute_address.ipv4.address
      ipv6 = google_compute_address.ipv6.address
    }
  }
}

output "github_variables" {
  description = "Repository variables the deploy, trackers and geo-refresh workflows read. None is a secret."
  value = {
    GCP_PROJECT_ID                          = var.project_id
    GCP_ZONE                                = google_compute_instance.edge.zone
    GCP_BUCKET                              = google_storage_bucket.assets.name
    GCP_DEPLOY_SERVICE_ACCOUNT              = google_service_account.deploy.email
    GCP_TRACKERS_SERVICE_ACCOUNT            = google_service_account.trackers.email
    GCP_WORKLOAD_IDENTITY_PROVIDER          = google_iam_workload_identity_pool_provider.github.name
    GCP_DATASETS_SERVICE_ACCOUNT            = google_service_account.datasets.email
    GCP_DATASETS_WORKLOAD_IDENTITY_PROVIDER = google_iam_workload_identity_pool_provider.datasets.name
  }
}

output "timing_addresses" {
  description = "The static addresses of the extra timing VMs, by region. Empty unless timing_zones is set."
  value = {
    for zone, t in local.timing : t.region => {
      zone = zone
      ipv4 = google_compute_address.timing_ipv4[zone].address
      ipv6 = google_compute_address.timing_ipv6[zone].address
    }
  }
}

output "timing_servers" {
  description = "The 9 timing servers, by region: the Cloud Run address, and the miiror name once timing_names is set and the region can be mapped."
  value = {
    for region, t in local.timing_regions : region => {
      run_url = google_cloud_run_v2_service.timing[region].uri
      name    = contains(keys(local.timing_mapped), region) ? "t-${region}.${var.domain}" : null
    }
  }
}

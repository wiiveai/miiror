# The timing servers: one tiny Cloud Run service in each of 9 regions. Each
# answers GET /t with an empty 204 and nothing else. The page times 3 requests
# to each from the visitor's browser, and the slow ones rule places out
# (web/src/timing).
#
# Cloud Run is fine here and wrong for the edge. Google ends TLS in front of
# these, which would hide a visitor's handshake from the edge. A timing
# server reads nothing about the visitor at all, so it loses nothing.
#
# Guardrail 2 holds here too. Cloud Run writes a request log line, with the
# visitor's address, to Cloud Logging for every request. The exclusion below
# drops those lines before they are stored, along with anything the container
# prints, and nginx is told to write no log of its own.

locals {
  # 3 in the US, 2 in Europe, 2 in Asia, 1 in South America, 1 in Australia.
  # web/src/timing/regions.ts holds the same list and a test there fails if
  # the two drift.
  #
  # mapped says whether Cloud Run can put a t-<region>.<domain> name on the
  # service. Its domain mappings exist in 10 regions only, and Sao Paulo and
  # Sydney are not among them. Those 2 services run, but have no miiror.com
  # name, and the page does not ask them. The other way to name them is a
  # load balancer. See "Timing servers" in README.md.
  timing_regions = {
    "us-west1"             = { mapped = true }
    "us-central1"          = { mapped = true }
    "us-east4"             = { mapped = true }
    "europe-west1"         = { mapped = true }
    "europe-north1"        = { mapped = true }
    "asia-northeast1"      = { mapped = true }
    "asia-southeast1"      = { mapped = true }
    "southamerica-east1"   = { mapped = false }
    "australia-southeast1" = { mapped = false }
  }

  timing_mapped = var.timing_names ? { for region, t in local.timing_regions : region => t if t.mapped } : {}
  timing_hosts  = [for region, t in local.timing_mapped : "t-${region}.${var.domain}"]

  # nginx 1.30.9, the alpine-slim build, pinned by the digest of its image
  # index so the tag can't move under us.
  timing_image = "docker.io/library/nginx@sha256:2192246648c6f5e77d39051cc572201eca0eb006a4bad0347eeab4768415b682"
}

# Drops every Cloud Run log line in this project before it is stored: the
# request log Google writes (which holds the visitor's address) and the
# container's stdout and stderr. An exclusion can only take logs away.
resource "google_logging_project_exclusion" "timing" {
  name        = "miiror-timing-no-logs"
  description = "Timing servers keep no request log (AGENTS.md, guardrail 2)."
  filter      = "resource.type=\"cloud_run_revision\""
}

# The services run as this account, which is granted nothing. Without it
# they would run as the project's default account, which can do far more.
resource "google_service_account" "timing" {
  account_id   = "miiror-timing"
  display_name = "miiror timing servers: no roles"

  depends_on = [google_project_service.enabled]
}

resource "google_cloud_run_v2_service" "timing" {
  for_each = local.timing_regions

  name     = "miiror-timing"
  location = each.key
  ingress  = "INGRESS_TRAFFIC_ALL"

  # Anyone may call it: it is public and answers with nothing. This turns the
  # caller check off for the service, so no IAM grant names everyone.
  invoker_iam_disabled = true
  deletion_protection  = false

  template {
    service_account                  = google_service_account.timing.email
    execution_environment            = "EXECUTION_ENVIRONMENT_GEN1"
    timeout                          = "5s"
    max_instance_request_concurrency = 200

    # Scales to 0. A cold start only slows the first request to a region,
    # and the page drops the first one anyway.
    scaling {
      min_instance_count = 0
      max_instance_count = 2
    }

    containers {
      image   = local.timing_image
      command = ["/bin/sh", "-c"]
      args    = ["printf '%s' \"$NGINX_CONF\" > /etc/nginx/nginx.conf && exec nginx -g 'daemon off;'"]

      env {
        name = "NGINX_CONF"
        value = templatefile("${path.module}/files/timing-nginx.conf.tftpl", {
          domain = var.domain
        })
      }

      ports {
        container_port = 8080
      }

      resources {
        cpu_idle = true
        limits = {
          cpu    = "1"
          memory = "128Mi"
        }
      }
    }
  }

  depends_on = [google_project_service.enabled, google_logging_project_exclusion.timing]
}

# t-<region>.<domain>, for the regions where Cloud Run offers it. Google
# gets the certificate. The edge's DNS answers each name with a CNAME to
# ghs.googlehosted.com (TIMING_HOSTS in the startup script).
resource "google_cloud_run_domain_mapping" "timing" {
  for_each = local.timing_mapped

  location = each.key
  name     = "t-${each.key}.${var.domain}"

  metadata {
    namespace = var.project_id
  }

  spec {
    route_name = google_cloud_run_v2_service.timing[each.key].name
  }
}

variable "project_id" {
  description = "ID of the GCP project that holds miiror and nothing else."
  type        = string

  # The ID ends up in a bucket name and in files the VM's root shell reads.
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id))
    error_message = "project_id must be a GCP project ID: 6 to 30 lowercase letters, digits and hyphens."
  }
}

variable "region" {
  description = "Region for the VM, its addresses and the bucket."
  type        = string
  default     = "us-central1"

  validation {
    condition     = can(regex("^[a-z]+-[a-z]+[0-9]+$", var.region))
    error_message = "region must be a GCP region such as us-central1."
  }
}

variable "zone" {
  description = "Zone for the VM. Defaults to the region's zone a."
  type        = string
  default     = null
}

variable "domain" {
  description = "The apex domain the edge serves and is the authoritative nameserver for."
  type        = string
  default     = "miiror.com"

  validation {
    condition     = can(regex("^([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$", var.domain))
    error_message = "domain must be a bare lowercase hostname such as miiror.com."
  }
}

variable "github_repository" {
  description = "The owner/name of the one GitHub repo whose main branch may deploy."
  type        = string
  default     = "wiiveai/miiror"

  # The value is written into the federation condition, inside quotes.
  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.github_repository))
    error_message = "github_repository must be owner/name."
  }
}

variable "deploy_workflow" {
  description = "Path of the one workflow file in that repo that may deploy."
  type        = string
  default     = ".github/workflows/deploy.yml"

  validation {
    condition     = can(regex("^\\.github/workflows/[A-Za-z0-9_.-]+\\.ya?ml$", var.deploy_workflow))
    error_message = "deploy_workflow must be a file under .github/workflows/."
  }
}

variable "trackers_workflow" {
  description = "Path of the one workflow file in that repo that may upload the tracker snapshot."
  type        = string
  default     = ".github/workflows/trackers.yml"

  validation {
    condition     = can(regex("^\\.github/workflows/[A-Za-z0-9_.-]+\\.ya?ml$", var.trackers_workflow))
    error_message = "trackers_workflow must be a file under .github/workflows/."
  }
}

variable "geo_refresh_workflow" {
  description = "Path of the one workflow file in that repo that may upload the geo datasets."
  type        = string
  default     = ".github/workflows/geo-refresh.yml"

  validation {
    condition     = can(regex("^\\.github/workflows/[A-Za-z0-9_.-]+\\.ya?ml$", var.geo_refresh_workflow))
    error_message = "geo_refresh_workflow must be a file under .github/workflows/."
  }
}

variable "acme_directory_url" {
  description = "ACME directory the edge gets its certificates from (ACME_DIRECTORY_URL). The default is Let's Encrypt production. Use https://acme-staging-v02.api.letsencrypt.org/directory to try a deploy first."
  type        = string
  default     = "https://acme-v02.api.letsencrypt.org/directory"

  validation {
    condition     = can(regex("^https://[A-Za-z0-9.-]+(/[A-Za-z0-9._/-]*)?$", var.acme_directory_url))
    error_message = "acme_directory_url must be an https URL."
  }
}

variable "timing_zones" {
  description = "Zones for the extra tiny VMs that time a visitor from other regions, 1 VM per zone, such as [\"europe-west1-b\", \"asia-southeast1-a\"]. Empty by default: no extra VM, address, subnet or firewall rule exists. Add to the end of the list only: a zone's place in the list picks its subnet range."
  type        = list(string)
  default     = []

  validation {
    condition     = alltrue([for z in var.timing_zones : can(regex("^[a-z]+-[a-z]+[0-9]+-[a-z]$", z))])
    error_message = "Each timing zone must be a GCP zone such as europe-west1-b."
  }

  validation {
    condition     = length(distinct([for z in var.timing_zones : regex("^(.+)-[a-z]$", z)[0]])) == length(var.timing_zones)
    error_message = "Each timing zone must be in a different region."
  }

  validation {
    condition     = length(var.timing_zones) <= 200
    error_message = "At most 200 timing zones: each takes one 10.10.x.0/24 subnet."
  }
}

variable "timing_names" {
  description = "Put the t-<region>.<domain> names on the timing servers and tell the edge about them. Leave false until the domain is verified for the account that runs tofu (see \"Timing servers\" in README.md): Cloud Run refuses to map a domain it can't see you own."
  type        = bool
  default     = false
}

variable "log_ttl_hours" {
  description = "How long the edge keeps request logs (LOG_TTL_HOURS, and logTtlHours in the readout contract). The VM's journal is capped to the same number."
  type        = number
  default     = 24

  validation {
    condition     = var.log_ttl_hours >= 2 && var.log_ttl_hours == floor(var.log_ttl_hours)
    error_message = "log_ttl_hours must be a whole number of hours, 2 or more."
  }
}

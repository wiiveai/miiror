variable "project_id" {
  description = "ID of the GCP project that holds miiror and nothing else."
  type        = string
}

variable "region" {
  description = "Region for the VM, its addresses and the bucket."
  type        = string
  default     = "us-central1"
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
}

variable "log_ttl_hours" {
  description = "How long the edge keeps request logs (logTtlHours in the readout contract). The VM's journal is capped to the same number."
  type        = number
  default     = 24

  validation {
    condition     = var.log_ttl_hours >= 2 && var.log_ttl_hours == floor(var.log_ttl_hours)
    error_message = "log_ttl_hours must be a whole number of hours, 2 or more."
  }
}

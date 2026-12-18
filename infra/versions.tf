terraform {
  required_version = ">= 1.10.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.12"
    }
  }

  # The state bucket is made by hand before the first apply (see README.md).
  # Its name is passed at init: tofu init -backend-config="bucket=<name>"
  backend "gcs" {
    prefix = "miiror"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

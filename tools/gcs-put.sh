#!/bin/bash
# Uploads one file to Cloud Storage with a single create request.
#
#   tools/gcs-put.sh [--replace] <file> gs://<bucket>/<object name>
#
# The workflows use this and not "gcloud storage cp", because cp reads the
# destination object's metadata before it writes, and the two accounts that
# upload hold no storage.objects.get on purpose (infra/deploy.tf and
# infra/datasets.tf). This sends one POST to the JSON API, which needs
# storage.objects.create and nothing else.
#
# --replace is for the datasets account, which writes the same names every
# week. Writing over an object needs storage.objects.delete, so this deletes
# the old object first (a 404 is fine: there was nothing to replace) and then
# creates the new one. Between the two requests the object is absent.
#
# The token comes from "gcloud auth print-access-token". It reaches curl in a
# config read from stdin, so it is never in an argument list, and this script
# never prints it. Run it without "set -x".
#
# GCS_PUT_ENDPOINT moves the API to another origin. Only the test in
# tools/tests/gcs_put_test.sh sets it. GCS_PUT_RETRIES is the number of
# retries after a 5xx, 408, 429 or a dropped connection (default 5).
set -euo pipefail

usage() {
  echo "usage: gcs-put.sh [--replace] <file> gs://<bucket>/<object name>" >&2
  exit 64
}

replace=0
if [[ "${1:-}" == --replace ]]; then
  replace=1
  shift
fi
[[ $# -eq 2 ]] || usage
file="$1"
dest="$2"

[[ "$dest" =~ ^gs://([a-z0-9][a-z0-9._-]{1,220}[a-z0-9])/(.+)$ ]] || usage
bucket="${BASH_REMATCH[1]}"
object="${BASH_REMATCH[2]}"
[[ "$object" != */ ]] || usage

if [[ ! -f "$file" || ! -s "$file" ]]; then
  echo "gcs-put: $file is missing or empty" >&2
  exit 66
fi

endpoint="${GCS_PUT_ENDPOINT:-https://storage.googleapis.com}"
retries="${GCS_PUT_RETRIES:-5}"
[[ "$retries" =~ ^[0-9]+$ ]] || usage

# Percent-encodes every byte that is not unreserved, "/" included: the JSON
# API takes an object name as one query value or one path segment.
urlencode() {
  local LC_ALL=C s="$1" out="" c i
  for ((i = 0; i < ${#s}; i++)); do
    c="${s:i:1}"
    case "$c" in
      [a-zA-Z0-9._~-]) out+="$c" ;;
      *) out+="$(printf '%%%02X' "'$c")" ;;
    esac
  done
  printf '%s' "$out"
}
name="$(urlencode "$object")"

token="$(gcloud auth print-access-token)"
if [[ ! "$token" =~ ^[A-Za-z0-9._~+/=-]+$ ]]; then
  echo "gcs-put: gcloud did not print an access token" >&2
  exit 69
fi

body="$(mktemp)"
trap 'rm -f "$body"' EXIT

# api <curl arguments>: one request with the token, retried on a 5xx. Prints
# the status code. The response body goes to $body.
api() {
  local proto=()
  if [[ "$endpoint" == https://* ]]; then
    proto=(--proto '=https')
  fi
  printf 'header = "Authorization: Bearer %s"\n' "$token" |
    curl --config - --silent --show-error "${proto[@]}" \
      --retry "$retries" --retry-connrefused --retry-max-time 600 \
      --connect-timeout 20 --max-time 1800 \
      --output "$body" --write-out '%{http_code}' "$@"
}

# Shows what the API said. The response to these requests holds the object's
# metadata or an error message, never the token.
explain() {
  echo "gcs-put: $1" >&2
  head -c 2000 "$body" >&2 || true
  echo >&2
}

if ((replace)); then
  status="$(api --request DELETE "$endpoint/storage/v1/b/$bucket/o/$name")" || {
    explain "could not delete gs://$bucket/$object"
    exit 1
  }
  case "$status" in
    200 | 204 | 404) ;;
    *)
      explain "could not delete gs://$bucket/$object: HTTP $status"
      exit 1
      ;;
  esac
fi

# --upload-file streams the file. "Expect:" stops curl waiting for a 100.
status="$(api --fail-with-body --request POST \
  --header "Content-Type: application/octet-stream" --header "Expect:" \
  --upload-file "$file" \
  "$endpoint/upload/storage/v1/b/$bucket/o?uploadType=media&name=$name")" || {
  explain "could not upload $file to gs://$bucket/$object: HTTP ${status:-none}"
  exit 1
}

echo "gcs-put: $file is at gs://$bucket/$object"

#!/bin/bash
# Uploads to Cloud Storage with create requests and no read of an object.
#
#   tools/gcs-put.sh [--replace] <file> gs://<bucket>/<object name>
#   tools/gcs-put.sh --sync <folder> gs://<bucket>/<prefix>/
#
# The workflows use this and not "gcloud storage cp" or "rsync". Both read
# before they write: cp asks for the destination object's metadata, and rsync
# lists the destination without its closing "/". The accounts that upload hold
# no storage.objects.get on purpose, and the one that can list can list only
# under its own prefix (infra/deploy.tf and infra/datasets.tf). The first form
# sends one POST to the JSON API, which needs storage.objects.create and
# nothing else.
#
# --replace is for the datasets account, which writes the same names every
# week. Writing over an object needs storage.objects.delete, so this deletes
# the old object first (a 404 is fine: there was nothing to replace) and then
# creates the new one. Between the two requests the object is absent.
#
# --sync is for the trackers account, which uploads about 10,000 small files
# and must take away the ones that left the snapshot. It creates every file
# in the folder under the prefix, 16 at a time, then lists the prefix and
# deletes each object the folder does not hold. It needs
# storage.objects.create, delete and list, and never reads an object. Nothing
# is deleted unless every upload passed and the whole list was read. A file
# name may hold letters, digits and . _ ~ - / only.
#
# The token comes from "gcloud auth print-access-token", once per run. It
# reaches curl in a config read from stdin, so it is never in an argument
# list or the environment, and this script never prints it. Run it without
# "set -x".
#
# GCS_PUT_ENDPOINT moves the API to a port on 127.0.0.1, and to nowhere else:
# the token never goes to another host. Only the test in
# tools/tests/gcs_put_test.sh sets it. GCS_PUT_RETRIES is the number of
# retries after a 5xx, 408, 429 or a dropped connection (default 5).
# GCS_PUT_PARALLEL is how many requests --sync runs at once (default 16).
set -euo pipefail

usage() {
  {
    echo "usage: gcs-put.sh [--replace] <file> gs://<bucket>/<object name>"
    echo "       gcs-put.sh --sync <folder> gs://<bucket>/<prefix>/"
  } >&2
  exit 64
}

mode=put
case "${1:-}" in
  --replace)
    mode=replace
    shift
    ;;
  --sync)
    mode=sync
    shift
    ;;
esac
[[ $# -eq 2 ]] || usage
file="$1"
dest="$2"

[[ "$dest" =~ ^gs://([a-z0-9][a-z0-9._-]{1,220}[a-z0-9])/(.+)$ ]] || usage
bucket="${BASH_REMATCH[1]}"
object="${BASH_REMATCH[2]}"
if [[ "$mode" == sync ]]; then
  [[ "$object" == */ ]] || usage
  if [[ ! -d "$file" ]]; then
    echo "gcs-put: $file is not a folder" >&2
    exit 66
  fi
  file="$(cd "$file" && pwd)"
else
  [[ "$object" != */ ]] || usage
  # curl reads "-" and "." as stdin, which holds the token.
  if [[ "$file" == - || "$file" == . || ! -f "$file" || ! -s "$file" ]]; then
    echo "gcs-put: $file is missing or empty" >&2
    exit 66
  fi
fi

endpoint="${GCS_PUT_ENDPOINT:-https://storage.googleapis.com}"
if [[ "$endpoint" != https://storage.googleapis.com && ! "$endpoint" =~ ^http://127\.0\.0\.1:[0-9]{1,5}$ ]]; then
  echo "gcs-put: GCS_PUT_ENDPOINT may only be a port on http://127.0.0.1" >&2
  exit 64
fi
retries="${GCS_PUT_RETRIES:-5}"
[[ "$retries" =~ ^[0-9]+$ ]] || usage
parallel="${GCS_PUT_PARALLEL:-16}"
[[ "$parallel" =~ ^[1-9][0-9]?$ ]] || usage

# Percent-encodes every byte that is not unreserved, "/" included: the JSON
# API takes an object name as one query value or one path segment. Sets
# $encoded and starts no process, so --sync can call it once per file.
urlencode() {
  local LC_ALL=C s="$1" c i n hex
  encoded=""
  for ((i = 0; i < ${#s}; i++)); do
    c="${s:i:1}"
    case "$c" in
      [a-zA-Z0-9._~-]) encoded+="$c" ;;
      *)
        printf -v n '%d' "'$c"
        printf -v hex '%%%02X' "$((n & 255))"
        encoded+="$hex"
        ;;
    esac
  done
}
urlencode "$object"
name="$encoded"

token="$(gcloud auth print-access-token)"
if [[ ! "$token" =~ ^[A-Za-z0-9._~+/=-]+$ ]]; then
  echo "gcs-put: gcloud did not print an access token" >&2
  exit 69
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
body="$work/body"

proto=(--proto '=http')
if [[ "$endpoint" == https://* ]]; then
  proto=(--proto '=https')
fi

# api <curl arguments>: one request with the token, retried on a 5xx. Prints
# the status code. The response body goes to $body.
api() {
  printf 'header = "Authorization: Bearer %s"\n' "$token" |
    curl --config - --silent --show-error "${proto[@]}" \
      --retry "$retries" --retry-connrefused --retry-max-time 600 \
      --connect-timeout 20 --max-time 1800 \
      --output "$body" --write-out '%{http_code}' "$@"
}

# batch <list> <ok statuses> <curl arguments>: many requests from one curl,
# $parallel at a time. <list> holds one "<file or ->|<url>" line per request.
# A request that ends in a 5xx, 408, 429 or no answer goes into the next
# round, up to $retries rounds: curl's own --retry is not used here, because
# with --parallel it waits for ever on some versions. Sets $failed to the
# number of requests that never passed and shows the first 10 of them. The
# urls hold object names and never the token.
batch() {
  local list="$1" ok="$2" round=0 rel url
  shift 2
  cp "$list" "$work/pending"
  : >"$work/hard"
  while :; do
    : >"$work/entries"
    while IFS='|' read -r rel url; do
      [[ "$rel" == - ]] || printf 'upload-file = "%s"\n' "$rel" >>"$work/entries"
      printf 'url = "%s"\noutput = "/dev/null"\n' "$url" >>"$work/entries"
    done <"$work/pending"
    {
      printf 'header = "Authorization: Bearer %s"\n' "$token"
      cat "$work/entries"
    } | curl --config - --silent --show-error --globoff "${proto[@]}" \
      --parallel --parallel-max "$parallel" \
      --connect-timeout 20 --max-time 1800 \
      --write-out '%{http_code} %{urlnum}\n' "$@" >"$work/results" || true
    : >"$work/again"
    awk -v ok="^($ok)\$" -v again="$work/again" -v hard="$work/hard" '
      NR == FNR { status[$2] = $1; next }
      {
        s = ((FNR - 1) in status) ? status[FNR - 1] : "000"
        if (s ~ ok) next
        if (s ~ /^(000|408|429|5[0-9][0-9])$/) print > again
        else print "HTTP " s " " $0 >> hard
      }' "$work/results" "$work/pending"
    if [[ ! -s "$work/again" || -s "$work/hard" || $round -ge $retries ]]; then
      break
    fi
    round=$((round + 1))
    sleep "$((round < 5 ? 1 << (round - 1) : 30))"
    cp "$work/again" "$work/pending"
  done
  sed 's/^/HTTP 5xx or no answer /' "$work/again" >>"$work/hard"
  failed="$(wc -l <"$work/hard" | tr -d ' ')"
  head -10 "$work/hard" | sed 's/|.*\/o[/?]/ /' >&2
}

# Shows what the API said. The response to these requests holds the object's
# metadata or an error message, never the token.
explain() {
  echo "gcs-put: $1" >&2
  head -c 2000 "$body" >&2 || true
  echo >&2
}

sync() {
  local folder="$1" names="$work/names" rel n=0 page url status stale
  (cd "$folder" && find . -type f | LC_ALL=C sort) >"$names"
  if [[ ! -s "$names" ]]; then
    echo "gcs-put: $folder holds no file" >&2
    exit 66
  fi
  if [[ -n "$(find "$folder" -type l -print | head -1)" ]]; then
    echo "gcs-put: $folder holds a symlink" >&2
    exit 65
  fi
  if LC_ALL=C grep -Evq '^\./[A-Za-z0-9._~/-]+$' "$names"; then
    echo "gcs-put: a file name in $folder holds a byte outside letters, digits and . _ ~ - /" >&2
    exit 65
  fi

  # 1. Create every file. Writing over an old object is still one request.
  while IFS= read -r rel; do
    rel="${rel#./}"
    urlencode "$rel"
    printf '%s\n' "$name$encoded" >>"$work/local"
    printf '%s|%s\n' "$rel" "$endpoint/upload/storage/v1/b/$bucket/o?uploadType=media&name=$name$encoded" >>"$work/uploads"
    n=$((n + 1))
  done <"$names"
  cd "$folder"
  batch "$work/uploads" 200 --request POST \
    --header "Content-Type: application/octet-stream" --header "Expect:"
  if [[ "$failed" != 0 ]]; then
    echo "gcs-put: $failed of $n uploads to gs://$bucket/$object failed, nothing was deleted" >&2
    exit 1
  fi

  # 2. List the prefix, with its closing "/": the account's grant matches a
  #    list on the prefix it asks for.
  : >"$work/remote"
  page=""
  while :; do
    url="$endpoint/storage/v1/b/$bucket/o?prefix=$name&fields=items%28name%29%2CnextPageToken&maxResults=1000"
    if [[ -n "$page" ]]; then
      urlencode "$page"
      url+="&pageToken=$encoded"
    fi
    status="$(api --request GET "$url")" || status="none"
    if [[ "$status" != 200 ]]; then
      explain "could not list gs://$bucket/$object: HTTP $status, nothing was deleted"
      exit 1
    fi
    if ! jq -r '.items[]?.name | @uri' "$body" >>"$work/remote" || ! page="$(jq -r '.nextPageToken // ""' "$body")"; then
      echo "gcs-put: the list of gs://$bucket/$object is not JSON, nothing was deleted" >&2
      exit 1
    fi
    [[ -n "$page" ]] || break
  done

  # 3. Delete what the folder does not hold. Both lists hold encoded names.
  stale="$work/stale"
  LC_ALL=C comm -23 <(LC_ALL=C sort -u "$work/remote") <(LC_ALL=C sort -u "$work/local") >"$stale"
  while IFS= read -r rel; do
    if [[ "$rel" != "$name"?* ]]; then
      echo "gcs-put: the list of gs://$bucket/$object holds a name outside it, nothing was deleted" >&2
      exit 1
    fi
  done <"$stale"
  if [[ -s "$stale" ]]; then
    sed "s|^|-\|$endpoint/storage/v1/b/$bucket/o/|" "$stale" >"$work/deletes"
    batch "$work/deletes" '200|204|404' --request DELETE
    if [[ "$failed" != 0 ]]; then
      echo "gcs-put: $failed old objects under gs://$bucket/$object could not be deleted" >&2
      exit 1
    fi
  fi
  echo "gcs-put: gs://$bucket/$object holds the $n files of $folder, $(wc -l <"$stale" | tr -d ' ') old ones deleted"
}

if [[ "$mode" == sync ]]; then
  sync "$file"
  exit 0
fi

if [[ "$mode" == replace ]]; then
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

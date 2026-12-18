#!/bin/bash
# Runs tools/gcs-put.sh against a tiny local server that stands in for the
# Cloud Storage JSON API, with a stub gcloud that prints a made-up token.
# No network and no GCP.
#
#   bash tools/tests/gcs_put_test.sh
set -euo pipefail

script="$(cd "$(dirname "$0")/.." && pwd)/gcs-put.sh"
work="$(mktemp -d)"
server_pid=""
cleanup() {
  [[ -z "$server_pid" ]] || kill "$server_pid" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

token="fake-token.For_tests-only"
mkdir -p "$work/bin"
cat >"$work/bin/gcloud" <<STUB
#!/bin/bash
[[ "\$*" == "auth print-access-token" ]] || exit 2
echo "$token"
STUB
chmod +x "$work/bin/gcloud"
export PATH="$work/bin:$PATH"

# One line per request in $work/requests: method, path with query, the
# Authorization and Content-Type headers, and the SHA-256 of the body.
# $work/plan holds one status per line, used up from the top. With no line
# left, DELETE answers 204 and POST answers 200.
cat >"$work/server.py" <<'PY'
import hashlib, http.server, json, os, sys

work = sys.argv[1]

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def answer(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length)
        with open(os.path.join(work, "requests"), "a") as log:
            log.write(json.dumps({
                "method": self.command,
                "path": self.path,
                "authorization": self.headers.get("Authorization"),
                "content_type": self.headers.get("Content-Type"),
                "sha256": hashlib.sha256(body).hexdigest(),
            }) + "\n")
        plan = os.path.join(work, "plan")
        lines = open(plan).read().split() if os.path.exists(plan) else []
        if lines:
            status = int(lines[0])
            with open(plan, "w") as f:
                f.write("\n".join(lines[1:]))
        else:
            status = 204 if self.command == "DELETE" else 200
        out = b"" if status == 204 else json.dumps({"status": status, "message": "from the fake"}).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    do_POST = do_DELETE = do_GET = do_PUT = do_HEAD = answer

    def log_message(self, *args):
        pass

server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
with open(os.path.join(work, "port"), "w") as f:
    f.write(str(server.server_address[1]))
server.serve_forever()
PY
python3 "$work/server.py" "$work" &
server_pid=$!
for _ in $(seq 50); do
  [[ -s "$work/port" ]] && break
  sleep 0.1
done
port="$(cat "$work/port")"
export GCS_PUT_ENDPOINT="http://127.0.0.1:$port"

failures=0
fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

# put <args>: runs the script with a clean request log and sets $status.
put() {
  : >"$work/requests"
  status=0
  bash "$script" "$@" >"$work/out.log" 2>&1 || status=$?
}

# field <line number> <key>: one value from the request log.
field() {
  sed -n "${1}p" "$work/requests" | python3 -c 'import json,sys; print(json.loads(sys.stdin.read() or "{}").get(sys.argv[1]))' "$2"
}

requests() {
  wc -l <"$work/requests" | tr -d ' '
}

printf 'release bytes\n' >"$work/edge"
sum="$(sha256sum "$work/edge" | cut -d' ' -f1)"
sha="$(printf '%040x' 1)"

# 1. A plain upload is one POST: no read, no list, no delete.
put "$work/edge" "gs://fake-assets/releases/$sha-100-1/edge"
[[ $status -eq 0 ]] || fail "a plain upload must pass, got $status: $(cat "$work/out.log")"
[[ "$(requests)" -eq 1 ]] || fail "a plain upload must be 1 request, got $(requests)"
[[ "$(field 1 method)" == POST ]] || fail "the upload must be a POST, got $(field 1 method)"
want="/upload/storage/v1/b/fake-assets/o?uploadType=media&name=releases%2F$sha-100-1%2Fedge"
[[ "$(field 1 path)" == "$want" ]] || fail "the upload path must be $want, got $(field 1 path)"
[[ "$(field 1 authorization)" == "Bearer $token" ]] || fail "the upload must carry the token as a Bearer header"
[[ "$(field 1 content_type)" == application/octet-stream ]] || fail "the upload must be sent as application/octet-stream"
[[ "$(field 1 sha256)" == "$sum" ]] || fail "the body must be the file, byte for byte"
! grep -qF "$token" "$work/out.log" || fail "the token must never be printed"

# 2. Every byte outside the unreserved set is percent-encoded in the name.
put "$work/edge" "gs://fake-assets/datasets/geo/a b+c&d=e?f#g%h_i~j.txt"
[[ $status -eq 0 ]] || fail "an upload with an odd name must pass, got $status"
want="/upload/storage/v1/b/fake-assets/o?uploadType=media&name=datasets%2Fgeo%2Fa%20b%2Bc%26d%3De%3Ff%23g%25h_i~j.txt"
[[ "$(field 1 path)" == "$want" ]] || fail "the name must be percent-encoded: want $want, got $(field 1 path)"

# 3. --replace deletes the old object, then creates the new one.
put --replace "$work/edge" "gs://fake-assets/datasets/geo/_meta.json"
[[ $status -eq 0 ]] || fail "a replace must pass, got $status: $(cat "$work/out.log")"
[[ "$(requests)" -eq 2 ]] || fail "a replace must be 2 requests, got $(requests)"
[[ "$(field 1 method)" == DELETE ]] || fail "a replace must delete first, got $(field 1 method)"
[[ "$(field 1 path)" == "/storage/v1/b/fake-assets/o/datasets%2Fgeo%2F_meta.json" ]] || fail "the delete path is wrong: $(field 1 path)"
[[ "$(field 1 authorization)" == "Bearer $token" ]] || fail "the delete must carry the token as a Bearer header"
[[ "$(field 2 method)" == POST ]] || fail "a replace must create after the delete, got $(field 2 method)"
[[ "$(field 2 path)" == "/upload/storage/v1/b/fake-assets/o?uploadType=media&name=datasets%2Fgeo%2F_meta.json" ]] || fail "the create path after a delete is wrong: $(field 2 path)"
[[ "$(field 2 sha256)" == "$sum" ]] || fail "the body after a delete must be the file"

# 4. Nothing to replace is not an error: a 404 on the delete is ignored.
echo 404 >"$work/plan"
put --replace "$work/edge" "gs://fake-assets/datasets/geo/tor.txt"
[[ $status -eq 0 ]] || fail "a 404 on the delete must be ignored, got $status: $(cat "$work/out.log")"
[[ "$(requests)" -eq 2 && "$(field 2 method)" == POST ]] || fail "the upload must follow a 404 on the delete"

# 5. Any other refusal of the delete stops before the upload.
echo 403 >"$work/plan"
put --replace "$work/edge" "gs://fake-assets/datasets/geo/tor.txt"
[[ $status -eq 1 ]] || fail "a 403 on the delete must fail, got $status"
[[ "$(requests)" -eq 1 ]] || fail "nothing may be uploaded after a refused delete"

# 6. A 5xx is tried again, on the upload and on the delete.
echo 503 >"$work/plan"
put "$work/edge" "gs://fake-assets/releases/$sha-100-2/edge"
[[ $status -eq 0 ]] || fail "a 503 then a 200 must pass, got $status: $(cat "$work/out.log")"
[[ "$(requests)" -eq 2 ]] || fail "a 503 must be retried once, got $(requests) requests"
[[ "$(field 2 sha256)" == "$sum" ]] || fail "the retry must send the whole file again"
echo 500 >"$work/plan"
put --replace "$work/edge" "gs://fake-assets/datasets/geo/tor.txt"
[[ $status -eq 0 && "$(requests)" -eq 3 ]] || fail "a 500 on the delete must be retried, got $status and $(requests) requests"

# 7. A 403 fails at once, shows the API's message and never the token.
echo 403 >"$work/plan"
put "$work/edge" "gs://fake-assets/releases/$sha-100-3/edge"
[[ $status -eq 1 ]] || fail "a 403 on the upload must fail, got $status"
[[ "$(requests)" -eq 1 ]] || fail "a 403 must not be retried, got $(requests) requests"
grep -q "from the fake" "$work/out.log" || fail "a failed upload must show what the API said"
grep -q "HTTP 403" "$work/out.log" || fail "a failed upload must show the status"
! grep -qF "$token" "$work/out.log" || fail "the token must never be printed, on a failure either"

# 8. A 5xx that never clears fails once the retries run out.
printf '503\n503\n' >"$work/plan"
GCS_PUT_RETRIES=1 put "$work/edge" "gs://fake-assets/releases/$sha-100-4/edge"
[[ $status -eq 1 && "$(requests)" -eq 2 ]] || fail "a lasting 503 must fail after the retries, got $status and $(requests) requests"

# 9. Bad arguments send nothing.
put "$work/edge" "fake-assets/releases/edge"
[[ $status -eq 64 ]] || fail "a destination that is not gs:// must exit 64, got $status"
put "$work/edge" "gs://fake-assets/releases/"
[[ $status -eq 64 ]] || fail "a destination that ends in / must exit 64, got $status"
put "$work/edge"
[[ $status -eq 64 ]] || fail "a missing destination must exit 64, got $status"
: >"$work/empty"
put "$work/empty" "gs://fake-assets/releases/empty"
[[ $status -eq 66 ]] || fail "an empty file must exit 66, got $status"
put "$work/nothing" "gs://fake-assets/releases/nothing"
[[ $status -eq 66 ]] || fail "a missing file must exit 66, got $status"
[[ "$(requests)" -eq 0 ]] || fail "bad arguments must send no request"

# 10. The script never turns tracing on and never passes the token as an argument.
! grep -nE '^[[:space:]]*set -[a-z]*x' "$script" || fail "gcs-put.sh must not trace its commands"
! grep -nE -- '(--header|-H) "Authorization' "$script" || fail "the token must reach curl on stdin, not in an argument"

if ((failures > 0)); then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "gcs-put: all checks passed"

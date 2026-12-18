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
# A GET of the object list answers from $work/objects, one name per line, 2
# names to a page.
cat >"$work/server.py" <<'PY'
import hashlib, http.server, json, os, sys, threading, urllib.parse

work = sys.argv[1]
lock = threading.Lock()

class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def answer(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length)
        with lock:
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
        url = urllib.parse.urlsplit(self.path)
        if status == 204:
            out = b""
        elif status == 200 and self.command == "GET" and url.path.endswith("/o"):
            query = urllib.parse.parse_qs(url.query)
            listing = os.path.join(work, "objects")
            names = open(listing).read().split("\n") if os.path.exists(listing) else []
            names = [n for n in names if n.startswith(query["prefix"][0])]
            at = int(query.get("pageToken", ["0"])[0])
            page = {"items": [{"name": n} for n in names[at:at + 2]]}
            if at + 2 < len(names):
                page["nextPageToken"] = str(at + 2)
            out = json.dumps(page).encode()
        else:
            out = json.dumps({"status": status, "message": "from the fake"}).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    do_POST = do_DELETE = do_GET = do_PUT = do_HEAD = answer

    def log_message(self, *args):
        pass

server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
server.daemon_threads = True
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

# A run that hangs fails by name. macOS has no timeout, so it runs without.
limit=(env)
if command -v timeout >/dev/null; then
  limit=(timeout 120)
fi

# put <args>: runs the script with a clean request log and sets $status.
put() {
  : >"$work/requests"
  status=0
  "${limit[@]}" bash "$script" "$@" >"$work/out.log" 2>&1 || status=$?
  [[ $status -ne 124 ]] || fail "gcs-put.sh $* did not end in 120 s: $(cat "$work/out.log")"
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

# 10. A name with bytes outside ASCII is encoded byte by byte.
put "$work/edge" "gs://fake-assets/datasets/geo/$(printf 'caf\xc3\xa9').txt"
[[ $status -eq 0 ]] || fail "an upload with a UTF-8 name must pass, got $status"
want="/upload/storage/v1/b/fake-assets/o?uploadType=media&name=datasets%2Fgeo%2Fcaf%C3%A9.txt"
[[ "$(field 1 path)" == "$want" ]] || fail "a UTF-8 name must be encoded byte by byte: want $want, got $(field 1 path)"

# 11. The token goes to storage.googleapis.com or a port on 127.0.0.1 only.
for origin in https://storage.example http://127.0.0.1.example:80 "http://127.0.0.1:$port/x" "http://localhost:$port"; do
  GCS_PUT_ENDPOINT="$origin" put "$work/edge" "gs://fake-assets/releases/$sha-100-5/edge"
  [[ $status -eq 64 && "$(requests)" -eq 0 ]] || fail "the endpoint $origin must be refused with 64 and no request, got $status"
done

# paths <method>: the sorted paths of the logged requests with that method.
paths() {
  python3 -c 'import json,sys
for p in sorted(r["path"] for r in map(json.loads, open(sys.argv[1])) if r["method"] == sys.argv[2]): print(p)' "$work/requests" "$1"
}

# 12. --sync creates every file, lists the prefix with its closing "/" and
#     deletes what the folder does not hold. It never reads an object.
mkdir -p "$work/snap/ne" "$work/snap/sh"
echo '{"a":1}' >"$work/snap/_meta.json"
echo '{"b":2}' >"$work/snap/ne/news.example.json"
echo '{"c":3}' >"$work/snap/sh/shop.example.json"
printf '%s\n' datasets/trackers/_meta.json datasets/trackers/ne/news.example.json \
  datasets/trackers/ol/old.example.json datasets/trackers/ol/older.example.json \
  "datasets/trackers/odd name&x.json" datasets/geo/tor.txt >"$work/objects"
put --sync "$work/snap" "gs://fake-assets/datasets/trackers/"
[[ $status -eq 0 ]] || fail "a sync must pass, got $status: $(cat "$work/out.log")"
want="/upload/storage/v1/b/fake-assets/o?uploadType=media&name=datasets%2Ftrackers%2F_meta.json
/upload/storage/v1/b/fake-assets/o?uploadType=media&name=datasets%2Ftrackers%2Fne%2Fnews.example.json
/upload/storage/v1/b/fake-assets/o?uploadType=media&name=datasets%2Ftrackers%2Fsh%2Fshop.example.json"
[[ "$(paths POST)" == "$want" ]] || fail "a sync must create each file once: $(paths POST)"
want="/storage/v1/b/fake-assets/o/datasets%2Ftrackers%2Fodd%20name%26x.json
/storage/v1/b/fake-assets/o/datasets%2Ftrackers%2Fol%2Fold.example.json
/storage/v1/b/fake-assets/o/datasets%2Ftrackers%2Fol%2Folder.example.json"
[[ "$(paths DELETE)" == "$want" ]] || fail "a sync must delete the 3 objects the folder does not hold and no other: $(paths DELETE)"
[[ "$(paths GET | wc -l | tr -d ' ')" -eq 3 ]] || fail "a list of 5 names, 2 to a page, is 3 requests: $(paths GET)"
! paths GET | grep -v '^/storage/v1/b/fake-assets/o?prefix=datasets%2Ftrackers%2F&fields=' || fail "every GET must be a list of datasets/trackers/ with its closing /"
python3 - "$work/requests" "$work/snap/ne/news.example.json" "Bearer $token" <<'PY' || fail "a sync must send each file byte for byte, with the token on every request"
import hashlib, json, sys
rows = [json.loads(l) for l in open(sys.argv[1])]
want = hashlib.sha256(open(sys.argv[2], "rb").read()).hexdigest()
news = [r for r in rows if r["method"] == "POST" and r["path"].endswith("news.example.json")]
ok = len(news) == 1 and news[0]["sha256"] == want and news[0]["content_type"] == "application/octet-stream"
ok = ok and all(r["authorization"] == sys.argv[3] for r in rows)
kinds = [r["method"] for r in rows]
last_post = max(i for i, k in enumerate(kinds) if k == "POST")
ok = ok and all(i > last_post for i, k in enumerate(kinds) if k != "POST")
sys.exit(0 if ok else 1)
PY
! grep -qF "$token" "$work/out.log" || fail "the token must never be printed by a sync"
grep -q "the 3 files of .*, 3 old ones deleted" "$work/out.log" || fail "a sync must say what it did: $(cat "$work/out.log")"

# 13. With nothing old in the bucket a sync deletes nothing.
printf '%s\n' datasets/trackers/_meta.json >"$work/objects"
put --sync "$work/snap" "gs://fake-assets/datasets/trackers/"
[[ $status -eq 0 && -z "$(paths DELETE)" ]] || fail "a sync with nothing old must delete nothing, got $status: $(paths DELETE)"

# 14. A refused upload stops the sync before the list and the deletes.
printf '%s\n' datasets/trackers/ol/old.example.json >"$work/objects"
echo 403 >"$work/plan"
put --sync "$work/snap" "gs://fake-assets/datasets/trackers/"
[[ $status -eq 1 ]] || fail "a sync with a refused upload must fail, got $status"
[[ -z "$(paths GET)$(paths DELETE)" ]] || fail "nothing may be listed or deleted after a refused upload"
grep -q "1 of 3 uploads" "$work/out.log" || fail "a failed sync must say how many uploads failed: $(cat "$work/out.log")"
! grep -qF "$token" "$work/out.log" || fail "the token must never be printed by a failed sync"

# 15. A 5xx on one upload of a sync is tried again.
echo 503 >"$work/plan"
put --sync "$work/snap" "gs://fake-assets/datasets/trackers/"
[[ $status -eq 0 ]] || fail "a sync with one 503 must pass, got $status: $(cat "$work/out.log")"
[[ "$(paths POST | wc -l | tr -d ' ')" -eq 4 ]] || fail "one 503 in a sync is 4 uploads for 3 files"
[[ "$(paths DELETE | wc -l | tr -d ' ')" -eq 1 ]] || fail "the sync after a retry must still delete the old object"

printf '503\n503\n503\n503\n' >"$work/plan"
GCS_PUT_RETRIES=1 GCS_PUT_PARALLEL=1 put --sync "$work/snap" "gs://fake-assets/datasets/trackers/"
[[ $status -eq 1 && -z "$(paths GET)$(paths DELETE)" ]] || fail "a lasting 503 in a sync must fail after the retries and delete nothing, got $status"
[[ "$(paths POST | wc -l | tr -d ' ')" -eq 6 ]] || fail "3 files with 1 retry and a lasting 503 are 6 uploads, got $(paths POST | wc -l)"
rm -f "$work/plan"

# 16. A refused list deletes nothing, and a refused delete fails the sync.
printf '200\n200\n200\n403\n' >"$work/plan"
put --sync "$work/snap" "gs://fake-assets/datasets/trackers/"
[[ $status -eq 1 && -z "$(paths DELETE)" ]] || fail "a refused list must fail and delete nothing, got $status"
printf '200\n200\n200\n200\n403\n' >"$work/plan"
put --sync "$work/snap" "gs://fake-assets/datasets/trackers/"
[[ $status -eq 1 ]] || fail "a refused delete must fail the sync, got $status"
grep -q "1 old objects" "$work/out.log" || fail "a refused delete must be counted: $(cat "$work/out.log")"

# 17. A sync sends nothing for a bad folder, a bad name or a destination
#     with no closing "/".
put --sync "$work/snap" "gs://fake-assets/datasets/trackers"
[[ $status -eq 64 ]] || fail "a sync to a prefix with no closing / must exit 64, got $status"
put --sync "$work/snap" "gs://fake-assets/"
[[ $status -eq 64 ]] || fail "a sync to the whole bucket must exit 64, got $status"
put --sync "$work/edge" "gs://fake-assets/datasets/trackers/"
[[ $status -eq 66 ]] || fail "a sync of a file must exit 66, got $status"
mkdir "$work/none"
put --sync "$work/none" "gs://fake-assets/datasets/trackers/"
[[ $status -eq 66 ]] || fail "a sync of an empty folder must exit 66, got $status"
mkdir "$work/odd"
echo x >"$work/odd/a b.json"
put --sync "$work/odd" "gs://fake-assets/datasets/trackers/"
[[ $status -eq 65 ]] || fail "a sync of a name with a space must exit 65, got $status"
rm "$work/odd/a b.json"
echo x >"$work/odd/a\"b.json"
put --sync "$work/odd" "gs://fake-assets/datasets/trackers/"
[[ $status -eq 65 ]] || fail "a sync of a name with a quote must exit 65, got $status"
rm "$work/odd/a\"b.json"
echo x >"$work/odd/real.json"
ln -s real.json "$work/odd/link.json"
put --sync "$work/odd" "gs://fake-assets/datasets/trackers/"
[[ $status -eq 65 ]] || fail "a sync of a folder with a symlink must exit 65, got $status"
[[ "$(requests)" -eq 0 ]] || fail "a bad sync must send no request"

# 18. The script never turns tracing on and never passes the token as an argument.
! grep -nE '^[[:space:]]*set -[a-z]*x' "$script" || fail "gcs-put.sh must not trace its commands"
! grep -nE -- '(--header|-H) "Authorization' "$script" || fail "the token must reach curl on stdin, not in an argument"

if ((failures > 0)); then
  echo "$failures check(s) failed" >&2
  exit 1
fi
echo "gcs-put: all checks passed"

#!/usr/bin/env bash
# Runs files/timing-nginx.conf.tftpl in a real nginx and asks it what a
# browser would. The plan-time test only reads the config as text. This one
# checks what it does: GET /t is an empty 204 that the page's origin, and no
# other, may read. It sets no cookie and writes no log.
#
# Needs nginx and curl. Uses a temp folder and a port on 127.0.0.1.
set -euo pipefail

if ! command -v nginx >/dev/null; then
  echo "timing nginx test: nginx is not installed" >&2
  exit 1
fi

dir="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
port="$((20000 + RANDOM % 20000))"
trap 'nginx -c "$tmp/nginx.conf" -p "$tmp" -s stop 2>/dev/null || true; rm -rf "$tmp"' EXIT

fails=0
fail() {
  echo "FAIL: $*" >&2
  fails=$((fails + 1))
}

# The config as OpenTofu renders it, with 3 changes so it runs outside the
# container: the port, the temp folders (a runner is not root) and the user
# (the image has "nginx", a runner may not). Nothing in the server block
# changes apart from the port.
user="nginx"
id -u nginx >/dev/null 2>&1 || user="$(id -un)"
# shellcheck disable=SC2016 # ${domain} is the template's placeholder, not a shell variable
sed -e 's/${domain}/miiror.example/g' \
  -e "s/listen 8080;/listen 127.0.0.1:$port;/" \
  -e "s/^user nginx;/user $user;/" \
  -e "s|^http {|http {\n  client_body_temp_path $tmp/b; proxy_temp_path $tmp/p; fastcgi_temp_path $tmp/f; uwsgi_temp_path $tmp/u; scgi_temp_path $tmp/s;|" \
  "$dir/files/timing-nginx.conf.tftpl" >"$tmp/nginx.conf"
# shellcheck disable=SC2016
if grep -qF '${' "$tmp/nginx.conf"; then
  fail "the template has a placeholder this test does not fill"
fi

nginx -c "$tmp/nginx.conf" -p "$tmp" 2>"$tmp/start.err" || {
  cat "$tmp/start.err" >&2
  fail "nginx refused the config"
  exit 1
}
for _ in $(seq 50); do
  curl -s --noproxy '*' -o /dev/null "http://127.0.0.1:$port/" && break
  sleep 0.1
done

# ask <name> <curl args...>: headers land in $tmp/<name>.h, the body in $tmp/<name>.b
ask() {
  local name="$1"
  shift
  curl -s --noproxy '*' -D "$tmp/$name.h" -o "$tmp/$name.b" "$@"
}
status() { head -1 "$tmp/$1.h" | tr -d '\r' | cut -d' ' -f2; }
header() { tr -d '\r' <"$tmp/$1.h" | grep -i "^$2:" | cut -d' ' -f2- || true; }

ask get "http://127.0.0.1:$port/t"
[[ "$(status get)" == 204 ]] || fail "GET /t answered $(status get), not 204"
[[ ! -s "$tmp/get.b" ]] || fail "GET /t has a body"
[[ "$(header get access-control-allow-origin)" == "https://miiror.example" ]] || fail "GET /t allows '$(header get access-control-allow-origin)'"
[[ "$(header get cache-control)" == "no-store" ]] || fail "GET /t may be cached"

# Another site's page: the answer never names it, so its script can't read
# the response. Cookies it sends are ignored and none comes back.
ask other -H 'Origin: https://other.example' -H 'Cookie: id=user-A' "http://127.0.0.1:$port/t"
[[ "$(header other access-control-allow-origin)" == "https://miiror.example" ]] || fail "another origin got '$(header other access-control-allow-origin)'"
for h in set-cookie access-control-allow-credentials timing-allow-origin etag last-modified; do
  for r in get other; do
    [[ -z "$(header "$r" "$h")" ]] || fail "$r: the answer carries $h"
  done
done

ask post -X POST -d 'x=1' "http://127.0.0.1:$port/t"
[[ "$(status post)" == 405 ]] || fail "POST /t answered $(status post), not 405"
for path in / /t/ /t/x /T /index.html; do
  ask miss "http://127.0.0.1:$port$path"
  [[ "$(status miss)" == 404 ]] || fail "GET $path answered $(status miss), not 404"
done

# No log: after all of that, nginx has written nothing but its pid file.
wrote="$(find "$tmp" -type f -size +0c ! -name 'nginx.conf' ! -name '*.pid' ! -name '*.h' ! -name '*.b' ! -name 'start.err')"
[[ -z "$wrote" ]] || fail "nginx wrote: $wrote"
if grep -rqE '127\.0\.0\.1|GET /t' "$tmp" --include='*.log' 2>/dev/null; then
  fail "a log holds a request"
fi

if ((fails)); then
  echo "timing nginx test: $fails failed" >&2
  exit 1
fi
echo "timing nginx test: all passed"

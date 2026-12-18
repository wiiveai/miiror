# edge

The Go service on the VM. It ends TLS itself, answers `GET /api/readout` and serves the built client. See `AGENTS.md` at the repo root for the rules it keeps.

## What it does

- Listens on 443 with its own TLS. Certificates come from ACME (Let's Encrypt by default). Port 80 redirects to HTTPS.
- Keeps a copy of each connection's raw ClientHello and computes its [JA4](https://github.com/FoxIO-LLC/ja4) from those bytes.
- Watches the first HTTP/2 frames of each connection and builds the fingerprint `SETTINGS|WINDOW_UPDATE|PRIORITY|pseudo-header order`, for example `1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p` for Chrome.
- Returns one JSON document per visit that validates against `contract/readout.schema.json`. Today it fills `ip`, `tls`, `h2`, `headers`, `logTtlHours` and `ms`. A field it can't fill is left out.
- Serves `web/dist`. Files with a content hash in their name under `/assets/` are cached for a year. Everything else is revalidated.
- Writes one log line per connection to one file: time, address, JA4, HTTP/2 fingerprint. A timer deletes lines before they reach `LOG_TTL_HOURS`. The file stops taking lines at 64 MiB until a prune makes room, and if a prune fails the file is emptied.
- Sends `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and a `Content-Security-Policy` on every response. The policy is `default-src 'self'` plus `data:` and `blob:` images and inline style attributes, which is what `web` uses. It names no other host.
- Takes the visitor's address from the TCP connection only. `X-Forwarded-For` and headers like it are never read.
- Drops a client that stalls: 10 seconds to finish the TLS handshake and the request headers, 30 seconds for a request, 60 for a response, 2 minutes idle.
- Makes no outbound request to a third-party service while serving a visit. `GET /api/trace` does send packets, and keeps the rule this way: every probe is an ICMP echo request addressed to the visitor's own address, it carries a fixed payload and nothing about the visitor, and no service is asked about a hop (no reverse DNS, no whois: owner and city come from a dataset on the VM). The only calls out to a service are to the ACME server, from a background task that loads certificates before visitors can use them.

## Layout

| Path | What |
|---|---|
| `main.go` | reads the environment and runs the server |
| `ja4` | ClientHello parser, JA4, and the rules that match a hello to a browser family |
| `h2fp` | passive HTTP/2 frame parser and fingerprint |
| `peek` | the listener: TLS, plus the copy of the hello and the first HTTP/2 frames |
| `readout` | builds the JSON from one request |
| `reqlog` | the log file and its expiry |
| `trace` | `GET /api/trace`: the route from the edge to the visitor, and its rate limit |
| `server` | routing, static files, ACME, the redirect |

## Build and test

```sh
cd edge
go test ./...
CGO_ENABLED=0 go build -trimpath -o edge .   # one static Linux binary
```

## Configuration

All from the environment. These are the exact names the binary reads. It reads no `MIIROR_*` name, so the systemd unit's environment file has to use these.

| Variable | Default | What |
|---|---|---|
| `LISTEN_ADDR` | `:443` | HTTPS listener |
| `REDIRECT_ADDR` | `:80` | plain HTTP listener: ACME http-01 and the redirect |
| `STATIC_DIR` | `web/dist` | the built client |
| `LOG_FILE` | `/var/log/miiror/requests.log` | the one request log |
| `LOG_TTL_HOURS` | `24` | 1 to 8760. Lines are deleted before they are this old. The readout returns it as `logTtlHours` |
| `ACME_HOSTS` | `miiror.com` | comma-separated names to get certificates for |
| `ACME_DIRECTORY_URL` | Let's Encrypt production | set to `https://acme-staging-v02.api.letsencrypt.org/directory` for staging |
| `ACME_CACHE_DIR` | `/var/lib/miiror/acme` | where certificates and the account key are kept |
| `ACME_EMAIL` | none | optional contact for the ACME account |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | none | use a certificate from disk instead of ACME (local runs) |

Run it locally with a throwaway certificate:

```sh
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -keyout key.pem -out cert.pem -days 1 -subj /CN=localhost
LISTEN_ADDR=127.0.0.1:8443 REDIRECT_ADDR=127.0.0.1:8080 LOG_FILE=./requests.log \
  TLS_CERT_FILE=cert.pem TLS_KEY_FILE=key.pem STATIC_DIR=../web/dist ./edge
curl -k https://localhost:8443/api/readout
```

## `GET /api/trace`

Returns `{ v, ms, route }`, where `route` is described in `contract/readout.schema.json`. It has no setting and reads no environment name.

- The target is the address of the TCP connection the request arrived on. No query parameter, header or body is read, so a request can't name another target. An address that is not on the public internet (loopback, link-local, private, carrier-grade NAT `100.64.0.0/10`, reserved) is not probed.
- One trace per address per 10 minutes (an IPv6 address counts as its /64) and 20 at once. Over either limit it returns 429 with `Retry-After`. The table of recent addresses is in memory only and an entry is dropped after 10 minutes. Traces are written to no log.
- It sends one ICMP echo request per TTL, 20 ms apart, up to TTL 30, and one more to each TTL that stayed silent after 1 s. That is at most 60 small packets per trace. It stops when the visitor's address answers, and after 3.5 s it returns the hops it has. A router that answers "unreachable" is listed once and nothing is listed past it.
- Each hop has its masked address and round-trip time. Owner and city come from `edge/geo` through `trace.Locate`, which `server.go` passes as `nil` until that package is on main. The last hop is `you` and carries no address, owner or city.
- It opens a raw ICMP socket per trace, which needs `CAP_NET_RAW`. Without it, or when no probe can be sent at all (no route, no IPv6 on the machine), the endpoint returns 503 and the page hides the panel. The firewall has to let ICMP "time exceeded", "destination unreachable" and "echo reply" (and their ICMPv6 forms) back in.

## `tls.real` and `tls.match`

`tls.claimed` is the browser the User-Agent names. `tls.real` is the family whose TLS stack wrote the hello: `Chromium`, `Firefox` or `Safari`. The rules are in `ja4/family.go` and each one is a trait only that stack has. A hello that fits none gets no `tls.real` and no `tls.match`: the edge doesn't guess.

## Test recordings

`ja4/testdata` holds ClientHellos as hex, each with a note on where it came from. `safari.hex` is the Safari hello as replayed by utls, not a capture from a Safari install. Replace it with a real capture when one is to hand.

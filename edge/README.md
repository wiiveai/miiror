# edge

The Go service on the VM. It ends TLS itself, answers `GET /api/readout` and serves the built client. See `AGENTS.md` at the repo root for the rules it keeps.

## What it does

- Listens on 443 with its own TLS. Certificates come from ACME (Let's Encrypt by default). Port 80 redirects to HTTPS.
- Keeps a copy of each connection's raw ClientHello and computes its [JA4](https://github.com/FoxIO-LLC/ja4) from those bytes.
- Watches the first HTTP/2 frames of each connection and builds the fingerprint `SETTINGS|WINDOW_UPDATE|PRIORITY|pseudo-header order`, for example `1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p` for Chrome.
- Returns one JSON document per visit that validates against `contract/readout.schema.json`. Today it fills `ip`, `tls`, `h2`, `headers`, `logTtlHours` and `ms`. A field it can't fill is left out.
- Serves `web/dist`. Files with a content hash in their name under `/assets/` are cached for a year. Everything else is revalidated.
- Writes one log line per connection to one file: time, address, JA4, HTTP/2 fingerprint. A timer deletes lines before they reach `LOG_TTL_HOURS`. The file stops taking lines at 64 MiB until a prune makes room, and if a prune fails the file is emptied.
- Counts 5 events per UTC day at `POST /api/count/<event>`: `visit`, `section07`, `share`, `wiive`, `shared`. The event name in the path is the whole message. The body is never read, no cookie is set or read, and the address is not used, so a count can't be tied to a visit. Rows older than 400 days are deleted.
- Counts opted-in fingerprint hashes at `POST /api/rarity`. The readout carries a public salt in `rarity.salt`. After the visitor presses the button, the page sends `{"salt", "hash"}`, where `hash` is the SHA-256 of `salt + ":" + fingerprint hash` in lowercase hex, and gets back `{"same", "total"}`. The edge stores one count per hash and no time, address or visit. Every `RARITY_SALT_DAYS` days the salt is replaced and all hash counts are deleted. At most 100,000 different hashes are held in one period.
- Answers `GET /api/stats` with the daily counters and the rarity totals, only for `Authorization: Bearer <STATS_TOKEN>`. It never returns a hash. With no token set the route is a 404.
- Refuses a count or rarity request that a browser marks as coming from another site (`Sec-Fetch-Site`).
- Limits count and rarity posts per connection: 12 at once, then 1 more every 5 seconds, and 429 past that. The budget lives with the connection, is not keyed by address and is not written anywhere.
- Saves the counters with a sync and a rename, so a crash leaves the old file or the new one. If the counts file can't be opened at startup, the edge still serves the page and the readout with counting off (the count routes are 404, the readout has no `rarity`) and leaves the file as it is.
- Sends `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and a `Content-Security-Policy` on every response. The policy is `default-src 'self'` plus `data:` and `blob:` images and inline style attributes, which is what `web` uses. It names no other host.
- Takes the visitor's address from the TCP connection only. `X-Forwarded-For` and headers like it are never read.
- Drops a client that stalls: 10 seconds to finish the TLS handshake and the request headers, 30 seconds for a request, 60 for a response, 2 minutes idle.
- Makes no outbound request while serving a visit. The only calls out are to the ACME server, from a background task that loads certificates before visitors can use them.

## Layout

| Path | What |
|---|---|
| `main.go` | reads the environment and runs the server |
| `ja4` | ClientHello parser, JA4, and the rules that match a hello to a browser family |
| `h2fp` | passive HTTP/2 frame parser and fingerprint |
| `peek` | the listener: TLS, plus the copy of the hello and the first HTTP/2 frames |
| `readout` | builds the JSON from one request |
| `reqlog` | the log file and its expiry |
| `counts` | the daily counters, the opt-in rarity counts and `/api/stats` |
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
| `COUNTS_FILE` | `/var/lib/miiror/counts.json` | the counters, saved once a minute and on shutdown |
| `STATS_TOKEN` | none | bearer token for `GET /api/stats`, 24 characters or more. Unset turns the route off |
| `RARITY_SALT_DAYS` | `30` | 1 to 365. How long one rarity salt and its hash counts live. The readout returns it as `rarity.rotatesDays` |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | none | use a certificate from disk instead of ACME (local runs) |

Run it locally with a throwaway certificate:

```sh
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -keyout key.pem -out cert.pem -days 1 -subj /CN=localhost
LISTEN_ADDR=127.0.0.1:8443 REDIRECT_ADDR=127.0.0.1:8080 LOG_FILE=./requests.log \
  TLS_CERT_FILE=cert.pem TLS_KEY_FILE=key.pem STATIC_DIR=../web/dist ./edge
curl -k https://localhost:8443/api/readout
```

## `tls.real` and `tls.match`

`tls.claimed` is the browser the User-Agent names. `tls.real` is the family whose TLS stack wrote the hello: `Chromium`, `Firefox` or `Safari`. The rules are in `ja4/family.go` and each one is a trait only that stack has. A hello that fits none gets no `tls.real` and no `tls.match`: the edge doesn't guess.

## Test recordings

`ja4/testdata` holds ClientHellos as hex, each with a note on where it came from. `safari.hex` is the Safari hello as replayed by utls, not a capture from a Safari install. Replace it with a real capture when one is to hand.

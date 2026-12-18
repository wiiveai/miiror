# edge

The Go service on the VM. It ends TLS itself, answers `GET /api/readout` and serves the built client. See `AGENTS.md` at the repo root for the rules it keeps.

## What it does

- Listens on 443 with its own TLS. Certificates come from ACME (Let's Encrypt by default). Port 80 redirects to HTTPS.
- Keeps a copy of each connection's raw ClientHello and computes its [JA4](https://github.com/FoxIO-LLC/ja4) from those bytes.
- Watches the first HTTP/2 frames of each connection and builds the fingerprint `SETTINGS|WINDOW_UPDATE|PRIORITY|pseudo-header order`, for example `1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p` for Chrome.
- Returns one JSON document per visit that validates against `contract/readout.schema.json`. Today it fills `ip`, `tls`, `h2`, `tcp`, `headers`, `logTtlHours` and `ms`. A field it can't fill is left out.
- Serves `web/dist`. Files with a content hash in their name under `/assets/` are cached for a year. Everything else is revalidated.
- Writes one log line per connection to one file: time, address, JA4, HTTP/2 fingerprint. A timer deletes lines before they reach `LOG_TTL_HOURS`. The file stops taking lines at 64 MiB until a prune makes room, and if a prune fails the file is emptied.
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
| `tcpfp` | SYN capture, the OS signatures, hops and handshake round-trip time |
| `readout` | builds the JSON from one request |
| `reqlog` | the log file and its expiry |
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

## `tls.real` and `tls.match`

`tls.claimed` is the browser the User-Agent names. `tls.real` is the family whose TLS stack wrote the hello: `Chromium`, `Firefox` or `Safari`. The rules are in `ja4/family.go` and each one is a trait only that stack has. A hello that fits none gets no `tls.real` and no `tls.match`: the edge doesn't guess.

## `tcp`

`tcpfp` opens one packet socket (AF_PACKET, Linux only) with a kernel filter that passes only SYNs sent to the port in `LISTEN_ADDR`. It has no setting of its own. The kernel copies at most 256 bytes of each, enough for the headers. Each SYN is held in memory, keyed by source address and port, for 30 seconds: a timer drops the ones whose connection never came, within 35 seconds. At most 65536 wait at once, and past that new ones are not kept, so a SYN flood costs visitors their `tcp.os` and `tcp.hops` and nothing else. When the connection is accepted the SYN moves to that connection and is dropped when the connection closes. Nothing from it is logged or written to disk.

- `tcp.os` is the family whose signature the SYN fits, the way p0f matches: initial TTL, window, MSS and option order. The signatures are listed above `Classify` in `tcpfp/classify.go`. A SYN that fits none gets no `tcp.os`.
- `Android` against `Linux` rests on one trait, the first window (65535 against a multiple of the MSS). A Linux machine with enlarged receive buffers can send 65535 too, so the page shows `tcp.os` as a guess.
- Every current macOS and iOS release sends the same SYN, so the value for both is `macOS or iOS`. Only the old layouts p0f tells apart (iOS to 6, Mac OS X 10.x) get `iOS` or `macOS`.
- `tcp.hops` is the initial TTL guess (the smallest of 64, 128, 255 that the observed TTL fits under) minus the observed TTL. More than 35 is not believed and is left out.
- `tcp.rttMs` is the kernel's round-trip time (`TCP_INFO`) read at accept, when its one sample is the handshake: SYN-ACK out, ACK back.
- `tcp.distanceKm` is `rttMs * 67`, to 2 significant figures, capped at 20000. That is light in fibre (200 km per ms), one way, over a route 1.5 times the straight line. It runs high on slow access links.

The socket needs `CAP_NET_RAW`. Without it, or on anything but Linux, the edge logs `tcp readout off` once at start, serves as before and leaves `tcp` out.

## Test recordings

`tcpfp/testdata` holds SYNs as hex, from the IP header on. `linux-loopback.hex` is a real capture. The others are built from the published signature for that system, not captured from a device. Replace each with a real capture when one is to hand.

`ja4/testdata` holds ClientHellos as hex, each with a note on where it came from. `safari.hex` is the Safari hello as replayed by utls, not a capture from a Safari install. Replace it with a real capture when one is to hand.

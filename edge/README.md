# edge

The Go service on the VM. It ends TLS itself, answers `GET /api/readout` and serves the built client. See `AGENTS.md` at the repo root for the rules it keeps.

## What it does

- Listens on 443 with its own TLS. Certificates come from ACME (Let's Encrypt by default). Port 80 redirects to HTTPS.
- Keeps a copy of each connection's raw ClientHello and computes its [JA4](https://github.com/FoxIO-LLC/ja4) from those bytes.
- Watches the first HTTP/2 frames of each connection and builds the fingerprint `SETTINGS|WINDOW_UPDATE|PRIORITY|pseudo-header order`, for example `1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p` for Chrome.
- Returns one JSON document per visit that validates against `contract/readout.schema.json`. Today it fills `ip`, `geo`, `network`, `anonymizer`, `tls`, `h2`, `tcp`, `headers`, `dns.token`, `logTtlHours` and `ms`. A field it can't fill is left out.
- Serves `web/dist`. Files with a content hash in their name under `/assets/` are cached for a year. Everything else is revalidated.
- Serves the tracker snapshot that `jobs/trackers` builds at `/data/trackers/`, from `TRACKERS_DIR`, a folder outside the release. Only the names the job writes are looked for: `_top.json`, `_sites.json`, `_meta.json` and `<first 2 chars>/<site>.json`. Every answer carries `Cache-Control: no-cache`, so a new snapshot shows on the next visit. With the setting unset or the folder missing, every path there is a plain 404 and the page names no company. The path of a site file names the site a visitor came from. The handler reads the file and keeps nothing, and the request log has no path in it.
- Serves byte ranges of the map archive under section 02 at `/data/map/streets.pmtiles`, from `MAP_FILE`, a PMTiles file outside the release (`web/README.md`, "The map"). A `GET` must carry one `Range` of 8 MiB or less. Anything else is a 416: the whole file, a list of ranges, an open end. With the setting unset or the file missing the route is a plain 404 and the page keeps its particle streets. The bytes asked for say which tiles a page drew. The page picks them from the network circle in the readout, never from the browser's position. The handler keeps nothing, and the request log has no path and no header in it.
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
- Looks up city, network owner and Tor, relay and datacenter flags from files on the VM, so no lookup service sees the visitor's address. A file is used only when it matches its hash and is not too old. The same files name each hop of a trace and the DNS provider. See `geo/README.md`.
- Runs the authoritative DNS for the zone when `DNS_A` or `DNS_AAAA` is set, and uses it to see which resolver a visitor's browser asks. See "DNS" below.
- Makes no outbound request to a third-party service while serving a visit, unless `REVERSE_DNS=on` (off by default and in `infra`): then it sends one reverse DNS question for the visitor's address to the VM's resolver, cut off at 150 ms. `GET /api/trace` does send packets, and keeps the rule this way: every probe is an ICMP echo request addressed to the visitor's own address, it carries a fixed payload and nothing about the visitor, and no service is asked about a hop (no reverse DNS, no whois: owner and city come from a dataset on the VM). The only calls out to a service are to the ACME server, from background tasks that load certificates before visitors can use them.

## Layout

| Path | What |
|---|---|
| `main.go` | reads the environment and runs the server |
| `ja4` | ClientHello parser, JA4, and the rules that match a hello to a browser family |
| `h2fp` | passive HTTP/2 frame parser and fingerprint |
| `peek` | the listener: TLS, plus the copy of the hello and the first HTTP/2 frames |
| `tcpfp` | SYN capture, the OS signatures, hops and handshake round-trip time |
| `readout` | builds the JSON from one request |
| `geo` | city, network owner, owner kind, reverse DNS and anonymizer flags for one address, from local files |
| `reqlog` | the log file and its expiry |
| `counts` | the daily counters, the opt-in rarity counts and `/api/stats` |
| `trace` | `GET /api/trace`: the route from the edge to the visitor, and its rate limit |
| `dns` | the authoritative DNS server, the one-time labels, the resolver's provider, the `*.d` certificate |
| `server` | routing, static files, the tracker snapshot, ACME, the redirect |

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
| `TRACKERS_DIR` | none | the tracker snapshot served at `/data/trackers/`. It is not part of a release: on the VM it is `/opt/miiror/datasets/trackers`, filled from the bucket on each deploy and once a day. Unset, the route is a 404 |
| `MAP_FILE` | none | the PMTiles archive served at `/data/map/streets.pmtiles`. It is not part of a release, and no job uploads it or copies it to the VM yet. Unset, the route is a 404 |
| `LOG_FILE` | `/var/log/miiror/requests.log` | the one request log |
| `LOG_TTL_HOURS` | `24` | 1 to 8760. Lines are deleted before they are this old. The readout returns it as `logTtlHours` |
| `ACME_HOSTS` | `miiror.com` | comma-separated names to get certificates for |
| `ACME_DIRECTORY_URL` | Let's Encrypt production | set to `https://acme-staging-v02.api.letsencrypt.org/directory` for staging |
| `ACME_CACHE_DIR` | `/var/lib/miiror/acme` | where certificates and the account key are kept |
| `ACME_EMAIL` | none | optional contact for the ACME account |
| `GEO_DIR` | none | folder with the files `jobs/geo-refresh` writes, `_meta.json` included. Read once, at start. Unset, or a file missing, too old or not matching its hash: those readout fields are left out |
| `REVERSE_DNS` | `off` | `on` asks the system resolver for the visitor address's PTR name, for 150 ms at most |
| `COUNTS_FILE` | `/var/lib/miiror/counts.json` | the counters, saved once a minute and on shutdown |
| `STATS_TOKEN` | none | bearer token for `GET /api/stats`, 24 characters or more. Unset turns the route off |
| `RARITY_SALT_DAYS` | `30` | 1 to 365. How long one rarity salt and its hash counts live. The readout returns it as `rarity.rotatesDays` |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | none | use a certificate from disk instead of ACME (local runs) |
| `DNS_A`, `DNS_AAAA` | none | the VM's public addresses. The DNS server runs when either is set, and every name in the zone answers with them |
| `DNS_ADDR` | `:53` | DNS listener, UDP and TCP |
| `DNS_ZONE` | `miiror.com` | the zone served. One-time names live under `d.` of it |
| `DNS_NS` | `ns1.` and `ns2.` of the zone | comma-separated name servers. The first is the SOA's primary |
| `DNS_CAA` | `letsencrypt.org` | comma-separated CAs allowed to issue. Change it with `ACME_DIRECTORY_URL` |
| `ASN_FILE` | none | only read when `GEO_DIR` has no ASN database, which then names the DNS provider. An address-to-network table, the `ip2asn-combined.tsv` or `.tsv.gz` from iptoasn.com, read at start and again when the file changes. With neither, no provider is named |
| `TIMING_HOSTS` | none | comma-separated names of the timing servers, each `t-<region>.<DNS_ZONE>`. The DNS server answers each with a CNAME to `ghs.googlehosted.com`, and the policy lets the page call them. Anything else in the list stops the edge from starting |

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
- Each hop has its masked address and round-trip time. Owner and city come from `edge/geo` through `trace.Locate`: `server.go` passes `geo.(*DB).Locate`, which reads memory only. An owner whose kind is unknown is left out. The last hop is `you` and carries no address, owner or city.
- It opens a raw ICMP socket per trace, which needs `CAP_NET_RAW`. Without it, or when no probe can be sent at all (no route, no IPv6 on the machine), the endpoint returns 503 and the page hides the panel. The firewall has to let ICMP "time exceeded", "destination unreachable" and "echo reply" (and their ICMPv6 forms) back in.
## DNS

Section 03's "[Provider] sees every site you visit" needs to know which resolver the visitor's browser uses. A page can't ask that, so the edge watches it happen:

1. The readout carries `dns.token`, a random label signed with a key that exists only in the running process.
2. The page fetches `https://<token>.d.miiror.com/x`. The browser asks its resolver for the name, and the resolver asks this server. The fetch itself gets an empty 204.
3. The server notes the address the question came from against that label, in memory, for 60 seconds. It is never written to the log or anywhere else. Labels the process didn't issue in the last 60 seconds are answered and not noted. A label is noted once: a second question for the same name changes nothing.
4. `GET /api/dns/<token>` waits up to 3 seconds for the lookup, then returns `{"provider": "...", "resolverMasked": "203.0.113.x"}`, or 204 if no resolver has asked. The first 200 uses the token up and the server drops the address then. A token that is unknown, older than 60 seconds or already read is a 404.

The token is the only thing that guards the result. There is no cookie and no check of the caller's address: a phone can move between Wi-Fi and mobile data between the readout and the result. The token is 64 random bits plus a 64-bit signature, made new for every readout and sent over TLS to that visitor only, so it can't be guessed. The visitor's own resolver and network see the label in the DNS question. With it they could read one thing, once: the resolver's masked address, which is their own.

The table of noted lookups holds at most 100,000 entries. When it is full, new lookups are answered and not noted until entries expire.

`provider` comes from the network number of the resolver's address in the ASN database `edge/geo` loaded from `GEO_DIR` (or in `ASN_FILE` when there is none): AS13335 is Cloudflare, AS15169 Google, AS19281 Quad9, AS36692 OpenDNS, AS34939 NextDNS. Any other network is named by its owner in that file, which for most visitors is their ISP. An address the file doesn't have, or an owner whose kind is unknown, gets no `provider`.

The zone itself is small: SOA, NS and CAA at the apex, A and AAAA for the apex, the name servers, every name in `ACME_HOSTS` and anything under `d.`. `_acme-challenge` TXT records exist only while a certificate is being ordered: the certificate for `*.d.miiror.com` can only be proved over DNS, so the edge orders it with dns-01 in the background, publishes the record itself, and keeps the certificate next to the others in `ACME_CACHE_DIR`.

So that the server can't be aimed at someone else:

- Response rate limiting is always on: 20 UDP responses a second, 40 in a burst, per source /24 (IPv4) or /56 (IPv6). Over that, every second packet gets its own question back with the truncated bit and no records, and the others get nothing. A real resolver retries over TCP.
- The limiter tracks at most 50,000 networks. When the table is full, a network it has no room for is treated as over its limit. It is never emptied to make room: that would give every source a fresh burst.
- Over UDP, only a real answer from the zone is ever bigger than the question. A refusal, an error and a truncated reply are at most the size of what was sent, or are not sent.
- `ANY`, `AXFR` and `IXFR` are refused, as is any name outside the zone. It never recurses and never sets the "recursion available" bit.
- A UDP answer is at most 1232 bytes, or 512 without EDNS. A bigger one is sent empty with the truncated bit. Packets that are themselves answers, or come from a source port below 1024, are dropped.
- TCP takes 128 connections at a time and 16 of them from one /24 or /56, 16 questions each, 5 seconds idle, 1024 bytes a question.
- Names are compared the way DNS does it, in ASCII. Packet parsing is fuzzed: `go test ./dns -fuzz FuzzHandle`. A panic in the handler drops that one packet and leaves the rest of the edge running.

### Delegation

The registrar points the whole of `miiror.com` at this server. Register 2 nameserver (glue) records there and set them as the domain's nameservers:

| Nameserver | IPv4 glue | IPv6 glue |
|---|---|---|
| `ns1.miiror.com` | the value of `DNS_A` | the value of `DNS_AAAA` |
| `ns2.miiror.com` | the value of `DNS_A` | the value of `DNS_AAAA` |

Both names are this one machine. The glue has to equal `DNS_A` and `DNS_AAAA` exactly, because the zone answers `ns1` and `ns2` with those same addresses, and the names have to equal `DNS_NS`. Set no DS record: the zone is not signed. `infra/README.md` step 7 has the order to do it in.

What the zone answers once delegated:

| Name | Records |
|---|---|
| `miiror.com` | SOA, NS (`DNS_NS`), CAA (`0 issue` for each of `DNS_CAA`), A (`DNS_A`), AAAA (`DNS_AAAA`) |
| each name in `TIMING_HOSTS` | CNAME to `ghs.googlehosted.com`, whatever type is asked |
| each name in `DNS_NS` and `ACME_HOSTS` | A, AAAA |
| `<anything>.d.miiror.com` | A, AAAA |
| `_acme-challenge.d.miiror.com` | TXT, only while the `*.d` certificate is being ordered |
| anything else in the zone | NXDOMAIN with the SOA |

That is what ACME needs. The certificates for `ACME_HOSTS` are proved over TLS on 443 or HTTP on 80, which needs the A and AAAA records and a CAA answer. The `*.d.miiror.com` certificate is proved with the TXT record. The CA finds no CAA at `d.miiror.com` or `www`, climbs to the apex and finds its own name there.

When the DNS server is on, the `Content-Security-Policy` gains `connect-src 'self' https://*.d.miiror.com` so the page can make the fetch in step 2. With `TIMING_HOSTS` set, the same directive also names each timing server, `https://t-<region>.miiror.com`, one by one. The page's browser times 3 empty requests to each (`web/src/timing`). No wildcard covers them, so a name that isn't in the list is refused by the browser.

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

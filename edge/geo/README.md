# edge/geo

One lookup by address, from files on the VM:

```go
db := geo.Open(dir, reverseDNS)       // once, at start
res := db.Lookup(ctx, addr)           // per readout
```

`Result` holds city, region, country, latitude, longitude, accuracy radius, ASN, owner, owner kind, reverse DNS name, and the Tor, VPN, proxy and datacenter flags. The readout turns it into `geo`, `network` and `anonymizer`. A field the data can't fill stays empty and is left out of the readout.

The visitor's address is never sent to a lookup service. The one question that leaves the VM is reverse DNS, described below.

## The files

`Open` reads these from `GEO_DIR`. `jobs/geo-refresh` writes them. A missing or broken file is logged by name and skipped, and the edge still starts.

| File | What | Fills |
|---|---|---|
| `dbip-city-lite.mmdb` | DB-IP "IP to City Lite" | `geo` |
| `dbip-asn-lite.mmdb` | DB-IP "IP to ASN Lite" | `network.asn`, `network.owner`, `network.kind` |
| `tor.txt` | the Tor Project's bulk exit list | `anonymizer.tor` |
| `vpn.txt` | Mullvad's own list of its servers | `anonymizer.vpn` |
| `proxy.txt` | Apple's iCloud Private Relay egress ranges | `anonymizer.proxy` |
| `datacenter.txt` | the address ranges AWS and Google Cloud publish | `anonymizer.datacenter` |

The lists are text: one address or CIDR block per line, `#` for comments. One bad line fails the whole list, because half a list would answer "not on it" for addresses that are.

Both databases are held in memory, not mapped. A deploy replaces the files while the live edge is still using them.

## Licence and credit

DB-IP Lite is CC BY 4.0. DB-IP asks any page that shows results from it to carry the text "IP Geolocation by DB-IP" as a link to `https://db-ip.com`. The readout sends that as `geo.source` (with the database's month, "IP Geolocation by DB-IP, December 2026") and `geo.sourceUrl`. The page must print the first as a link to the second wherever it shows a city, a map or a network owner.

A database whose type this package can't credit is not loaded.

Other free options, and why they lost:

| Dataset | Why not |
|---|---|
| MaxMind GeoLite2 | Not an open licence: an account, a licence key in CI, and a EULA that makes you delete each file within 30 days of the next. It does carry an accuracy radius. The reader takes its format, so it is a file swap if the radius matters more than the terms |
| IPinfo Lite | CC BY-SA 4.0, and country and ASN only: no city |
| IP2Location LITE | CC BY-SA 4.0, and the city file needs an account |

## What DB-IP Lite doesn't have

**No accuracy radius.** `geo.radiusKm` is "the database's own accuracy radius", so with this database it is never sent. Nothing here makes one up.

**Month-old data, city level at best.** Some rows know a country and no city. Then `geo` has `country` and no `lat` or `lon`.

## Owner kind

The ASN database gives a number and a name. `kind.go` decides the kind in 2 steps:

1. A hand-checked list of about 55 large networks (`knownKinds`).
2. Words in the owner's name: "University" or "School", "Mobile", "Hosting" or "Cloud", "Telecom" or "Broadband" or a name ending in "net", then a company ending such as "Inc", "GmbH" or "S.A.". The first rule that matches wins. No match is `unknown`.

Step 2 is a guess from a name, and the page should say so.

How often it's wrong: 50 ASNs were drawn at random (fixed seed) from the 81,128 in DB-IP's June 2026 ASN file, and each label was checked by reading the name and what is publicly known about the organisation. The check was done by the AI session that wrote this package, not by a person at a desk with a phone, so treat it as a first estimate.

| Result | Count |
|---|---|
| labelled, and right | 28 |
| labelled, and wrong | 3 |
| labelled, could not be confirmed either way | 5 |
| `unknown`, and no kind fits (councils, agencies, an army) | 6 |
| `unknown`, though a kind does fit | 8 |

So 3 of 36 labels were wrong (8%), and up to 8 of 36 (22%) if every unconfirmed one is. `company` is the weak one: of 16, 9 right, 2 wrong, 5 unconfirmed. The misses are small providers with a plain company name and nothing in it that says "internet". `university`, `hosting` and `mobile` had no wrong label in the sample, but there were only 7 of them.

One rule was fixed after the sample showed it ("trading as" read as the Norwegian company ending "AS"), so the sample is no longer untouched.

A random ASN is not a random visitor. Most visitors sit on a few hundred large networks, and step 1 covers the biggest. Nobody has measured the error per visitor.

Better data exists and was not used: PeeringDB has a network type for about a third of ASNs, and its acceptable use policy needs a read by someone who can decide whether marketing a product fits. CAIDA's classification is for research use.

## Anonymizer flags

- `tor` is true or false whenever the exit list is loaded. The Tor Project lists every exit, so false means "not Tor", as of the day the list was fetched.
- `vpn`, `proxy` and `datacenter` are sent only when true. Left out means "not on a list we have". It never means "not a VPN": most VPN companies publish nothing.
- `vpn` today is Mullvad's server addresses only. The widest free list, X4BNet/lists_vpn, has no licence file, so it is not used.
- `datacenter` is also true when the owner kind is `hosting`.

The lists are as old as the last `geo-refresh` run plus the last deploy. Tor exits change daily.

## Reverse DNS

With `REVERSE_DNS=on`, `Lookup` asks the system resolver for the address's PTR name. On the VM that resolver is Google Cloud's, and it passes the question to the name servers of whoever runs the address's reverse zone, usually the visitor's own provider. That is the one way a visitor's address leaves the VM in this package. It is `off` by default and `on` in `infra`.

- The question is asked first and the answer collected last, so it has the whole local lookup to arrive in.
- It gets 150 ms. After that the name is left out. A resolver that ignores its deadline is abandoned on its own goroutine.
- Loopback, private and link-local addresses are never asked about.
- The answer is used only if it is a plain host name. It is not checked forward, so it is what the address's owner says, and nothing more.
- No answer is cached: the edge keeps the request log and nothing else.

## Tests

```sh
cd edge && go test ./geo/... ./readout/...
```

`mmdbtest` writes tiny MaxMind-format databases, because real ones are not committed. Every address in the tests is from a documentation range and every ASN is from AS64496 to AS64511. A test fails on any other. `mmdbtest` also holds the gzipped fixtures that `jobs/geo-refresh` tests download: `go test ./geo/mmdbtest -update` rewrites them.

# jobs/geo-refresh

Downloads the files `edge/geo` reads, checks them, and writes them to one folder. It runs ahead of time, once a month. Nothing here runs per visit, and nothing here sees a visitor.

## Run it

```sh
pnpm install --frozen-lockfile
node jobs/geo-refresh/refresh.mjs                    # this month, or last month if this one isn't out yet
node jobs/geo-refresh/refresh.mjs --month 2026-12    # one month by name
pnpm --filter @miiror/jobs-geo-refresh test
```

`--out` picks the folder (default `data/geo`, which is not committed). It prints the credit line the page has to show.

## What it writes

| File | From | Licence or terms |
|---|---|---|
| `dbip-city-lite.mmdb` | DB-IP "IP to City Lite", `download.db-ip.com/free/dbip-city-lite-<month>.mmdb.gz` | CC BY 4.0 |
| `dbip-asn-lite.mmdb` | DB-IP "IP to ASN Lite", `download.db-ip.com/free/dbip-asn-lite-<month>.mmdb.gz` | CC BY 4.0 |
| `tor.txt` | the Tor Project's bulk exit list | published so sites can recognise exits |
| `vpn.txt` | Mullvad's public list of its servers | the provider's own list |
| `proxy.txt` | Apple's iCloud Private Relay egress ranges | published so sites can recognise the relay |
| `datacenter.txt` | the ranges AWS and Google Cloud publish | each provider's own list |
| `_meta.json` | this run: month, credit line, and for each file its source, size, count and SHA-256 | |

The sources are in `config.json`. A list source is a URL, a format (`lines`, or `json` with the keys that hold addresses) and the fewest entries it may have.

The credit, from `_meta.json`: `line` ("IP Geolocation by DB-IP, December 2026") and `creditUrl` (`https://db-ip.com`). The edge sends the same 2 strings as `geo.source` and `geo.sourceUrl`.

## What it checks

DB-IP publishes no hash for the monthly files, so there is nothing to pin. Instead, before anything is written:

- every download is HTTPS
- each database unpacks, opens in a MaxMind-format reader, answers a lookup, names itself as the type expected, and is at least as big as the real one
- every list entry is an address or a CIDR block. One that isn't fails the run, so an error page never becomes half a list
- each list has at least its floor of entries

A run that fails writes nothing and leaves the last good folder alone.

## Getting the files to the VM

The monthly workflow (`.github/workflows/geo-refresh.yml`) keeps the folder as an artifact named `geo` for 45 days. No workflow can write to `datasets/` in the bucket today, so the last step is by hand:

```sh
gcloud storage rsync --recursive --delete-unmatched-destination-objects data/geo gs://<project id>-assets/datasets/geo
```

Then run the `deploy` workflow. `miiror-deploy` copies `datasets/` to `/opt/miiror/datasets` and restarts the edge, which reads `GEO_DIR=/opt/miiror/datasets/geo` at start.

`jobs/trackers` locates servers with the same city database. After a refresh, set its `GEO_MMDB_SHA256` repository variable to the `sha256` of `dbip-city-lite.mmdb` in `_meta.json`.

## Limits worth knowing

- DB-IP Lite has no accuracy radius, so the readout never has `geo.radiusKm`.
- `vpn.txt` is one provider. Most VPN companies publish nothing, and the widest community list (X4BNet/lists_vpn) has no licence file.
- The Tor list is a snapshot. Exits change daily and the edge only reads a new one when it restarts.

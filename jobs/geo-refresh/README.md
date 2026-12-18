# jobs/geo-refresh

Downloads the files `edge/geo` reads, checks them, and writes them to one folder. It runs ahead of time, once a week. Nothing here runs per visit, and nothing here sees a visitor.

## Run it

```sh
pnpm install --frozen-lockfile
node jobs/geo-refresh/refresh.mjs                    # this month, or last month if this one isn't out yet
node jobs/geo-refresh/refresh.mjs --month 2026-12    # one month by name
pnpm --filter @miiror/jobs-geo-refresh test
```

`--out` picks the folder (default `data/geo`, which is not committed). It prints the credit line the page has to show.

## What it writes

| File | From | Licence or terms | Credit the page prints |
|---|---|---|---|
| `dbip-city-lite.mmdb` | DB-IP "IP to City Lite", `download.db-ip.com/free/dbip-city-lite-<month>.mmdb.gz` | CC BY 4.0, commercial use allowed | "IP Geolocation by DB-IP", linked to `https://db-ip.com` |
| `dbip-asn-lite.mmdb` | DB-IP "IP to ASN Lite", `download.db-ip.com/free/dbip-asn-lite-<month>.mmdb.gz` | CC BY 4.0, commercial use allowed | the same line |
| `tor.txt` | Tor Project bulk exit list, `check.torproject.org/torbulkexitlist` | published by the Tor Project so sites can recognise exits | "Tor exit list from the Tor Project" |
| `proxy.txt` | Apple iCloud Private Relay egress ranges, `mask-api.icloud.com/egress-ip-ranges.csv` | published by Apple so sites can recognise the relay | "iCloud Private Relay ranges published by Apple" |
| `datacenter.txt` | AWS address ranges, `ip-ranges.amazonaws.com/ip-ranges.json`, and Google Cloud address ranges, `www.gstatic.com/ipranges/cloud.json` | each provider's own published list | "Address ranges published by AWS and Google Cloud" |
| `_meta.json` | this run: the day (`generated`), the month, the credit line, and for each file its source, size, count and SHA-256 | | |

The sources are in `config.json`. A list source is a URL, a format (`lines`, or `json` with the keys that hold addresses) and the fewest entries it may have.

The DB-IP credit is the one a licence requires. `_meta.json` has it as `line` ("IP Geolocation by DB-IP, December 2026") and `creditUrl` (`https://db-ip.com`), and the edge sends the same 2 strings as `geo.source` and `geo.sourceUrl` with every answer that holds a place or a network. The 3 lists are facts each party publishes about its own addresses for this purpose. None comes with a licence that asks for a credit, and the lines above are what the page should print anyway (guardrail 3: a named public dataset).

There is no `vpn.txt`. The edge would read one, and no VPN list with terms that allow this use is known: see "Limits worth knowing".

## What it checks

Each DB-IP URL names its month, so a run never takes a file from another month by accident. DB-IP publishes no SHA-256 to hold the download to, so the content can't be pinned ahead of time. Instead, before anything is written:

- every download is HTTPS
- each database unpacks, opens in a MaxMind-format reader, answers a lookup, names itself as the type expected, and is at least as big as the real one
- every list entry is an address or a CIDR block. One that isn't fails the run, so an error page never becomes half a list
- each list has at least its floor of entries

A run that fails writes nothing and leaves the last good folder alone.

After that the hashes take over. `_meta.json` records the SHA-256 of every file. The upload job checks each file against it before it uploads, and the edge checks again when it starts: a file that doesn't match its hash in `_meta.json` is not loaded, and with no `_meta.json` nothing is.

## How old the files may be

The edge checks age on every lookup, from `generated` for the lists and from each database's own build time:

| Data | Left out when older than |
|---|---|
| city, network owner | 100 days |
| relay and datacenter ranges | 45 days |
| Tor exit list | 8 days |

Left out means the field is not sent. A flag is never turned into `false` because its list is old.

## Getting the files to the VM

The workflow (`.github/workflows/geo-refresh.yml`) runs every week. Its first job downloads, checks and keeps the folder as an artifact named `geo` for 45 days. Its second job, `upload`, copies the files to `datasets/geo/` in the bucket. That job runs none of this repo's packages, and one file from it: `tools/gcs-put.sh`. It gets a Google token for the `miiror-datasets` account, which can write `datasets/geo/` and nothing else (see `infra/datasets.tf`). That account can't read an object, and `gcloud storage cp` reads the destination before it writes, so the job uploads with `tools/gcs-put.sh --replace`: one delete (a 404 is fine) and one create per file, straight to the Cloud Storage JSON API. It is skipped until `infra` is applied and the `GCP_DATASETS_WORKLOAD_IDENTITY_PROVIDER` and `GCP_DATASETS_SERVICE_ACCOUNT` repository variables are set.

`miiror-deploy` copies `datasets/` to `/opt/miiror/datasets` and restarts the edge, which reads `GEO_DIR=/opt/miiror/datasets/geo` at start. So new files reach visitors with the next deploy: run the `deploy` workflow after a refresh. Without a deploy, the Tor flag goes quiet 8 days after the last one.

By hand, from an account that can also read and list the bucket, the same upload is:

```sh
gcloud storage rsync --recursive --delete-unmatched-destination-objects data/geo gs://<project id>-assets/datasets/geo
```

The DNS server's provider line and the trace's hop owners read the same `dbip-asn-lite.mmdb`. There is no second network table to refresh.

`jobs/trackers` locates servers with the same city database. After a refresh, set its `GEO_MMDB_SHA256` repository variable to the `sha256` of `dbip-city-lite.mmdb` in `_meta.json`.

## Limits worth knowing

- DB-IP Lite has no accuracy radius, so the readout never has `geo.radiusKm`.
- No VPN list. Most VPN companies publish nothing. One provider's server API lists the addresses its users connect to, not the addresses their traffic leaves from, and comes with no terms for reuse. The widest community list (X4BNet/lists_vpn) has no licence file. So `anonymizer.vpn` is never sent until a list with usable terms is added to `config.json`.
- The Tor list is a snapshot. Exits change daily, the edge reads a new one only when it restarts, and it stops using one after 8 days.

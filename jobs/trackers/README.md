# jobs/trackers

Builds the data behind section 05: the companies whose code loads on the site a visitor came from, and where their servers are. It runs ahead of time, on a schedule. Nothing here runs per visit, and nothing here sees a visitor.

## Run it

```sh
pnpm install --frozen-lockfile
node jobs/trackers/build.mjs                              # step 1: download, join, write
node jobs/trackers/locate.mjs --mmdb path/to/city.mmdb --mmdb-sha256 <hex>    # step 2: resolve and locate
pnpm --filter @miiror/jobs-trackers test
```

Step 1 needs Node 22 and no packages. Step 2 needs the location database the edge uses, in MaxMind format (`--mmdb` or `MIIROR_GEO_MMDB`), and its SHA-256 (`--mmdb-sha256` or `MIIROR_GEO_MMDB_SHA256`). Step 2 checks the file against that hash before it parses it, and stops if the hash is missing or wrong. `_meta.json` records the hash in `geo.sha256`. `--dns 192.0.2.53` picks a resolver. Both steps take `--out` (default `data/trackers`, which is not committed). Step 1 replaces that directory whole, so it refuses one that holds anything other than an earlier snapshot.

The weekly workflow uploads the snapshot to `datasets/trackers/` in the private bucket, from a second job that holds the Google token and runs one file from the repo, `tools/gcs-put.sh`, with `--sync`. That job also writes `_sha256sums`, the SHA-256 of every file. The VM copies the snapshot on each deploy and once a day, swaps it in only when it matches that list, and the edge serves it at `/data/trackers/` (`infra/README.md`, "The tracker snapshot"). The upload is skipped until `GCP_TRACKERS_SERVICE_ACCOUNT` and the other `GCP_*` repository variables are set.

The build reads 2 repository variables, `GEO_MMDB_URL` and `GEO_MMDB_SHA256`. Change them together when the edge's database changes. With no URL the run warns and uploads a snapshot with no server places. With a URL and no hash, or a hash that doesn't match, the run fails.

## What it writes

| File | What |
|---|---|
| `<first-2-chars>/<site-domain>.json` | one site: `site`, `category`, and `companies` |
| `_top.json` | 3 whole site files under `news`, `shopping` and `social`, for a visitor with no referrer |
| `_sites.json` | every site that has a file, sorted, so the page can match a referrer host without probing |
| `_meta.json` | source, version, licence, counts, and `line`, the credit the page prints |

One company in a site file:

```json
{
  "id": "adco",
  "company": "AdCo",
  "share": 0.9,
  "categories": ["advertising", "site_analytics"],
  "collects": [{ "signal": "cookie", "share": 0.6 }, { "signal": "page", "share": 0.3 }],
  "domains": ["adco-ads.example", "adco-stats.example"],
  "servers": [{ "city": "Ashburn", "region": "Virginia", "country": "US", "countryName": "United States" }]
}
```

- `share` is the part of that site's page loads where the company's code was seen.
- `categories` are the dataset's own. `_meta.json` maps each to a short label.
- `collects` is what the dataset measured this company's trackers sending, across every site: `cookie` (a cookie was set or sent back, which the dataset does not prove is an ID), `id` (an ID in the request address), `page` (the address of the page). A signal is listed when a tracker sends it on at least 1 page in 10. `_meta.json` holds the sentence for each.
- `servers` is added by step 2, most domains first, 5 at most.

Anything the data can't name is left out: a tracker with no company, an unknown category, a domain that doesn't resolve, an address the location database doesn't know. A site with nothing left gets no file, and the page falls back to `_top.json`.

## The data and its licence

miiror markets a product, so every source has to allow commercial use. These do not, and must not be used here:

| Dataset | Licence |
|---|---|
| DuckDuckGo Tracker Radar | CC BY-NC-SA 4.0 |
| Ghostery TrackerDB (and the `trackerdb.sql` in whotracks.me since June 2023) | CC BY-NC-SA 4.0 |
| Disconnect tracking protection lists | CC BY-NC-SA 4.0 |

The job uses 2 sources, both CC BY 4.0, both pinned in `config.json` by version and SHA-256:

1. **WhoTracks.me monthly data** (`sites.csv`, `sites_trackers.csv`, `trackers.csv`). Which trackers were seen on each of the top 10,000 sites, and how often each sends an ID. The whotracks.me README licenses the monthly data sets under CC BY 4.0.
2. **The WhoTracks.me tracker database at commit `3d961e6` (2 August 2022)**. Company, category and domains for each tracker. At that commit the README licenses "the content of this project" under CC BY 4.0. It is the last revision before the file became a copy of TrackerDB, so the pin must not move. A test holds the commit, the URL and the file hash, and fails if any of them changes.

The cost of the second pin is age. Trackers added since 2022 have no company here, so they are left out: about 3 in 4 tracker rows are named. `_meta.json` records the exact count in `trackerRows`.

## Limits worth knowing

- Server places are looked up from the build machine. Big networks answer from the site nearest the asker, so a visitor's own copy may go somewhere closer to them. `_meta.json` says so in `geo.note`, and the page should too.
- The tracker lists name registrable domains. Step 2 asks for the domain, then `www.` in front of it, and gives up after that.
- Company names are as of 2022.

## Moving to a new month

Change `source.version` in `config.json`, run `node jobs/trackers/build.mjs --write-pins`, and commit the new hashes. Without `--write-pins` a file that doesn't match its pin stops the build, and so does a file with no pin at all. `--write-pins` never re-pins the tracker database.

Site and tracker domains come from the downloaded files, and each one becomes a file name and a DNS question. Only plain hostnames get through (lowercase letters, digits, hyphens, labels of 63 at most, 253 in all), and the writer refuses any path that would land outside the output directory.

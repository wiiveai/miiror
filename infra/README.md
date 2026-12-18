# infra

OpenTofu for the miiror GCP project. miiror has its own project, apart from the one that holds the wiive database. See `AGENTS.md` at the repo root for the 9 rules.

## What it makes

| File | What |
|---|---|
| `network.tf` | one VPC, one dual-stack subnet, a static IPv4 and IPv6 address, firewall rules |
| `vm.tf` | one e2-small Debian 12 VM, `miiror-edge`, and its startup script |
| `storage.tf` | one private bucket, and the VM's service account that can read it and nothing else |
| `deploy.tf` | Workload Identity Federation for GitHub Actions, and the deploy service account |
| `datasets.tf` | a second Workload Identity pool and the `miiror-datasets` service account: the `geo-refresh` workflow, and only it, may write and replace objects under `datasets/geo/` |
| `timing.tf` | extra tiny VMs in other regions. None by default. See "Timing VMs" |
| `run.tf` | the timing servers: a tiny Cloud Run service in 9 regions, and the rule that drops its logs. See "Timing servers" |
| `files/` | the startup script, the systemd unit, the journal cap, `miiror-deploy` and `miiror-log-ttl` |
| `tests/` | plan-time checks run with `tofu test`, and shell tests for the 2 scripts. None needs GCP credentials |

Open ports, from anywhere, on IPv4 and IPv6: 80/tcp, 443/tcp, 53/udp, 53/tcp. SSH is 22/tcp from Google's IAP range only.

ICMP is open too, from anywhere: `icmp` on IPv4 and IP protocol 58 (ICMPv6) on IPv6. The edge runs a traceroute back to you. Each router on the way answers a probe with an ICMP "time exceeded" packet, and those packets come from routers the VM never sent anything to, so GCP drops them unless a rule lets them in. Without the rule every hop times out. ICMP has no ports, and the rule opens nothing a program can listen on.

There is no load balancer and no Cloud CDN, and there can't be. Either would end TLS before the edge and hide your handshake, which is one of the things the page shows you. CI fails if one is added.

## What it keeps off

These are off because of rule 2 in `AGENTS.md`: the edge keeps request logs for `logTtlHours` and nothing else.

- No VPC flow logs and no firewall logs. Both would record visitor addresses outside the edge's log TTL.
- No logging or monitoring agent on the VM, and the VM's service account couldn't write to Cloud Logging if there were one.
- The edge keeps one request log, `/var/log/miiror/requests.log`, and deletes each line before it is `LOG_TTL_HOURS` old. That number is the `log_ttl_hours` variable (default 24).
- The edge only prunes while it runs. `miiror-log-ttl.timer` covers the rest: every 10 minutes, if the edge is down, it drops the lines that are about to pass the TTL.
- The opt-in rarity hashes in `/var/lib/miiror/counts.json` are deleted by the edge when their salt period (`RARITY_SALT_DAYS`) ends. The same timer does it while the edge is down. The daily counters in that file are not visitor data and are kept.
- The edge writes no request lines to the journal. The startup script still caps the journal at `log_ttl_hours`, so nothing else on the VM outlives the TTL either.
- `miiror-deploy` prints status lines only: never the request log, never a response body. No request log line reaches a GitHub Actions log.

## The bucket

`<project id>-assets`, private, with 3 prefixes:

| Prefix | What | Who writes it |
|---|---|---|
| `fonts/` | the licensed font files. Never in this repo | the founder, by hand |
| `datasets/` | the tracker snapshot under `datasets/trackers/`, and under `datasets/geo/` the files `edge/geo` reads: the DB-IP Lite city and ASN databases, the Tor, relay and datacenter lists, and `_meta.json` with the day and each file's SHA-256 | `jobs`. The trackers workflow uploads `datasets/trackers/` as `miiror-trackers`, which can create, replace, delete and list objects under that prefix and can't read them. The `upload` job of `.github/workflows/geo-refresh.yml` writes `datasets/geo/` every week as `miiror-datasets`, which can create and replace objects under that prefix and can't read, list or touch anything else |
| `releases/<release id>/` | `edge` and `web.tar.gz`. Deleted after 30 days | the deploy workflow |

A release id is `<commit sha>-<run id>-<run attempt>`. Every attempt gets its own folder, because the deploy account can create objects but can't replace one.

## How a deploy works

`.github/workflows/deploy.yml` runs on a push to `main` that touches `edge`, `web` or `contract`, or by hand.

1. It builds `edge` (static, linux/amd64) and `web`.
2. It gets a short-lived Google token through Workload Identity Federation. Only `.github/workflows/deploy.yml` of `wiiveai/miiror`, as it stands on `main`, can get one for the deploy account. There is no service account key.
3. It takes the SHA-256 of both files and uploads them to `releases/<release id>/` with `tools/gcs-put.sh`. The deploy account can create objects there and nowhere else, and can't read them. `gcloud storage cp` reads the destination before it writes and is refused with a 403, so no workflow uploads with it: `gcs-put.sh` sends one create request to the Cloud Storage JSON API.
4. It runs `sudo miiror-deploy <release id> <edge sha256> <web sha256>` on the VM over SSH through IAP.

On the VM, `miiror-deploy`:

1. Copies the 2 files from the bucket and checks them against the hashes. The hashes came over SSH, not through the bucket. On a mismatch it stops, and the live release is not touched.
2. Unpacks the release, adds the fonts and the datasets, points `/opt/miiror/current` at it and restarts `miiror-edge`.
3. Asks the new edge for a page on localhost, for up to 30 seconds: the unit is up, `http://127.0.0.1:80/` answers 301, and if a certificate for the domain is in the ACME cache, `https://<domain>/api/readout` on `127.0.0.1:443` answers 200. It has to pass twice in a row.
4. If that fails, points `current` back at the release that was live before, restarts, checks again, and exits non-zero either way so the workflow goes red. A first deploy has nothing to go back to and is left in place.
5. Keeps 3 releases on the VM: the live one, the one before, and 1 more.

Datasets live in `/opt/miiror/datasets`, shared by every release. A rollback does not put old datasets back. The edge reads `datasets/geo` only when it starts, and a deploy is what restarts it, so new geo files go live with the next deploy: run the `deploy` workflow after a `geo-refresh` run. The edge loads a geo file only when it matches its hash in `_meta.json`, and stops using one that is too old (the Tor list after 8 days), so a half-copied or stale folder leaves fields out and never shows wrong ones. The edge starts without the files too, and then leaves `geo`, `network` and `anonymizer` out of the readout.

### The tracker snapshot

Section 05 reads the snapshot `jobs/trackers` builds. It is data, not code, so it travels on its own:

1. `.github/workflows/trackers.yml` builds it once a week and uploads it to `datasets/trackers/` in the bucket. The upload job runs none of the repo's packages and one file from it, `tools/gcs-put.sh`. It gets a token for its own account, `miiror-trackers`, which only `.github/workflows/trackers.yml` on `main` can act as. That account can create, replace, delete and list objects under `datasets/trackers/` and nothing else: it can't read an object, can't deploy, can't reach the VM and can't read the fonts. `gcloud storage rsync` lists `datasets/trackers` with no closing `/` and is refused, so the job uploads with `tools/gcs-put.sh --sync`: one create per file, then a list of `datasets/trackers/` and one delete per object the snapshot no longer holds.
2. The upload job writes `_sha256sums` beside the snapshot: one line per file, its SHA-256 and its name.
3. On the VM, `miiror-trackers-sync` copies `datasets/trackers/` to a folder beside the live one and checks it against `_sha256sums`. It swaps the copy in only when every listed file is there with its hash, no other file is, and every name is one the edge serves. Anything else, such as a copy made halfway through an upload, exits 65 and the snapshot already on the VM stays. `miiror-deploy` runs it on every deploy, and a snapshot that fails the check does not stop the deploy. `miiror-trackers-sync.timer` runs it once a day, around 05:40 UTC, for the days between.
4. The edge serves `/opt/miiror/datasets/trackers` at `/data/trackers/` (`TRACKERS_DIR`). It reads from disk on each request, so nothing restarts.

Until the first upload there is no snapshot: the edge answers 404 there and the page names no company. To copy a new snapshot now: `sudo systemctl start miiror-trackers-sync`.

The unit runs as the user `miiror`, not root, with `CAP_NET_RAW` and `CAP_NET_BIND_SERVICE` and no other capability.

The workflow skips itself until the repository variables in step 5 below are set.

### What the edge is given

`/etc/miiror/edge.env` holds the names `edge/server/config.go` and `edge/server/dns.go` read, and no others. A test fails if the two drift.

| Variable | Value |
|---|---|
| `LISTEN_ADDR` | `:443` |
| `REDIRECT_ADDR` | `:80`, the redirect and the ACME http-01 challenge |
| `STATIC_DIR` | `/opt/miiror/current/web` |
| `LOG_FILE` | `/var/log/miiror/requests.log` |
| `LOG_TTL_HOURS` | the `log_ttl_hours` variable |
| `ACME_HOSTS` | the `domain` variable |
| `ACME_DIRECTORY_URL` | the `acme_directory_url` variable. Let's Encrypt production by default |
| `ACME_CACHE_DIR` | `/var/lib/miiror/acme`. The `*.d.<domain>` certificate and its account key go here too |
| `GEO_DIR` | `/opt/miiror/datasets/geo`, which `miiror-deploy` fills from `datasets/geo/` in the bucket. The edge reads it once, at start |
| `REVERSE_DNS` | `off`. With `on` the edge would send the visitor's address to the VM's resolver, and on to the reverse zone's name servers, for a PTR name. That is an outbound request while serving a visit, so it stays off |
| `COUNTS_FILE` | `/var/lib/miiror/counts.json` |
| `RARITY_SALT_DAYS` | `30` |
| `DNS_ADDR` | `:53`, UDP and TCP |
| `DNS_ZONE` | the `domain` variable |
| `DNS_NS` | `ns1.<domain>,ns2.<domain>`, the same 2 names as the `nameserver_records` output |
| `DNS_A` | the `ipv4` output. Setting it turns the DNS server on |
| `DNS_AAAA` | the `ipv6` output |
| `DNS_CAA` | `letsencrypt.org,pki.goog`. Google gets the timing names' certificates from either |
| `TIMING_HOSTS` | the mapped timing names, comma separated. Empty until `timing_names` is set |
| `TRACKERS_DIR` | `/opt/miiror/datasets/trackers`, copied from `datasets/trackers/` in the bucket by `miiror-deploy` and, once a day, by `miiror-trackers-sync` |

`STATS_TOKEN`, the bearer token for `GET /api/stats`, is not in `edge.env`. The startup script makes it on the VM, once, in `/etc/miiror/stats.env` (root and `miiror` can read it), and the unit loads that file too. It is never in the repo, the OpenTofu state or the instance metadata. Read it with `sudo cat /etc/miiror/stats.env`. To replace it: delete the file, run `sudo google_metadata_script_runner startup`, then `sudo systemctl restart miiror-edge`.

`TLS_CERT_FILE` and `TLS_KEY_FILE` are not set: they are for local runs and turn ACME off. `ACME_EMAIL` is optional and not set.

`DNS_A` and `DNS_AAAA` come from the 2 reserved addresses, so the zone answers with the same addresses the registrar's glue records hold. The edge can't read them off its own sockets: GCP gives the VM a private IPv4 address and translates.

`DNS_CAA` allows `letsencrypt.org`, for the edge's own certificates (production and staging), and `pki.goog`, because Google issues the timing names' certificates from Let's Encrypt or from Google Trust Services. If `acme_directory_url` ever names another CA, add that CA's domain to `DNS_CAA` in the startup script in the same change, or the CA will refuse to issue.

`ASN_FILE` is not set. The DNS server names a resolver's provider from the ASN database in `GEO_DIR`, the same file the readout and the trace use, so there is one network table and one job that refreshes it. Until `datasets/geo/` holds the files, `GET /api/dns/<token>` returns the resolver's masked address with no provider name, and the page hides the line.

The unit has `ProtectSystem=strict`, so the edge can write 2 folders and nothing else. systemd makes both, owned by `miiror`, mode 0700:

| Folder | Unit setting | What for |
|---|---|---|
| `/var/lib/miiror` | `StateDirectory=miiror` | the ACME cache (certificates and the account key) and `counts.json` (the daily counters and the opt-in rarity counts). The edge rewrites that file through `counts.json.tmp` |
| `/var/log/miiror` | `LogsDirectory=miiror` | the one request log. The edge rewrites it through `requests.log.tmp`, so it needs the folder |

### What the edge doesn't do yet

The edge in `edge/` listens on 443, 80 and, because `DNS_A` is set, 53, and reads each visitor's SYN from a packet socket. It runs the traceroute for `GET /api/trace` with the ICMP firewall rules and the `CAP_NET_RAW` capability above, and needs nothing else for it: no setting, no port, no folder. `CAP_NET_RAW` covers both the packet socket and the traceroute.

Port 53 needs nothing new on the VM: `CAP_NET_BIND_SERVICE` covers it, the firewall already lets 53/udp and 53/tcp in, and the DNS server writes only to `/var/lib/miiror/acme`.

## Manual steps

Nothing here has been applied. Do these once, in order. They need `gcloud` and `tofu` 1.10 or later.

### 1. Create the project

```sh
gcloud projects create miiror-prod --name miiror
```

Pick your own ID if that one is taken. Use it wherever `miiror-prod` appears below.

### 2. Link billing

```sh
gcloud billing accounts list
gcloud billing projects link miiror-prod --billing-account <billing account id>
```

### 3. Make the state bucket

OpenTofu can't make the bucket that holds its own state.

```sh
gcloud services enable serviceusage.googleapis.com cloudresourcemanager.googleapis.com storage.googleapis.com --project miiror-prod
gcloud storage buckets create gs://miiror-prod-tfstate --project miiror-prod --location us-central1 \
  --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update gs://miiror-prod-tfstate --versioning
```

### 4. First apply

```sh
cd infra
cp terraform.tfvars.example terraform.tfvars   # set project_id, region, domain
# For the first deploy, also set:
#   acme_directory_url = "https://acme-staging-v02.api.letsencrypt.org/directory"
gcloud auth application-default login
tofu init -backend-config="bucket=miiror-prod-tfstate"
tofu plan
tofu apply
```

The apply turns on the APIs it needs. If it fails on an API that was enabled seconds earlier, run it again.

### 5. Set the repository variables

`tofu output github_variables` prints 8 values. Set each as a repository variable (Settings, Secrets and variables, Actions, Variables). None is a secret.

`GCP_PROJECT_ID`, `GCP_ZONE`, `GCP_BUCKET`, `GCP_DEPLOY_SERVICE_ACCOUNT`, `GCP_TRACKERS_SERVICE_ACCOUNT`, `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DATASETS_SERVICE_ACCOUNT`, `GCP_DATASETS_WORKLOAD_IDENTITY_PROVIDER`

`GCP_DATASETS_SERVICE_ACCOUNT` and `GCP_DATASETS_WORKLOAD_IDENTITY_PROVIDER` are for `geo-refresh`. Until they are set, its upload job is skipped and the files stay a workflow artifact.

### 6. Upload the fonts

```sh
gcloud storage cp <font files> gs://miiror-prod-assets/fonts/
```

### 7. Set the 2 nameserver records at the registrar

The edge is the authoritative DNS for the domain, so the registrar has to point at the VM. `tofu output nameserver_records` prints the addresses.

At the registrar for `miiror.com`, register these 2 nameserver (glue) records, then set them as the domain's nameservers:

| Nameserver | IPv4 | IPv6 |
|---|---|---|
| `ns1.miiror.com` | the `ipv4` output | the `ipv6` output |
| `ns2.miiror.com` | the `ipv4` output | the `ipv6` output |

Both names point at the same VM. A registrar wants 2 names. There is 1 server, so DNS for the domain is down whenever the VM is.

Set no other record at the registrar: no DS record (the zone is not signed) and no third nameserver.

Do this only once the edge answers on port 53, which is after the first deploy (step 8). If you point the registrar at the VM before it does, the domain stops resolving. Check first, on both addresses and both transports:

```sh
dig @<ipv4 output> miiror.com NS +norecurse
dig @<ipv4 output> miiror.com SOA +norecurse +tcp
dig @<ipv6 output> ns1.miiror.com AAAA +norecurse
```

Each must come back with `status: NOERROR` and the `aa` flag. The certificate for `*.d.miiror.com` is ordered over DNS, so it only arrives after the registrar change has spread. The edge retries by itself, starting 5 minutes apart and backing off to 6 hours. Restart `miiror-edge` to try at once.

Until then, at whoever hosts the domain's DNS now, add an A record for `miiror.com` with the `ipv4` output and an AAAA record with the `ipv6` output. The edge can't get a certificate until the name reaches the VM.

### 8. First deploy

Run the `deploy` workflow by hand from the Actions tab. Until it has run once, the VM has no edge binary and `miiror-edge` stays idle.

Do the first deploy against Let's Encrypt staging (`acme_directory_url` in step 4), so a mistake doesn't use up the production rate limit. The edge refuses visitor handshakes until its certificate is loaded, which takes a minute or so after the name resolves to the VM. Check from your machine:

```sh
curl -sk -o /dev/null -w '%{http_code}\n' https://miiror.com/api/readout   # 200, with a staging certificate
```

Then go to production:

1. Remove `acme_directory_url` from `terraform.tfvars` and run `tofu apply`.
2. On the VM: `sudo google_metadata_script_runner startup`, then `sudo systemctl stop miiror-edge`, `sudo rm -rf /var/lib/miiror/acme`, `sudo systemctl start miiror-edge`. The cache has to go, or the edge keeps serving the staging certificate.

## Day to day

- SSH: `gcloud compute ssh miiror-edge --tunnel-through-iap --project miiror-prod --zone <zone>`. You need `roles/iap.tunnelResourceAccessor` and `roles/compute.osAdminLogin`.
- A change to the startup script updates the VM's metadata without replacing the VM. It takes effect on the next boot, or now: `sudo google_metadata_script_runner startup`.
- If the VM is replaced, its addresses stay. Run the `deploy` workflow again to put the edge back. The counters live on the VM's disk (`/var/lib/miiror/counts.json`), so a restart, a reboot and a deploy keep them, and a replaced VM starts them from 0 with a new stats token. Copy the file off first if the numbers matter.
- Read the counters: `curl -s -H "Authorization: Bearer <token>" https://miiror.com/api/stats`, with the token from `sudo cat /etc/miiror/stats.env` on the VM.
- A deploy that fails its health check rolls itself back. To go back by hand, on the VM: `sudo miiror-deploy <release id> <edge sha256> <web sha256>`. The deploy workflow prints all 3 in its last step. Releases stay in the bucket for 30 days.
- A change to `files/miiror-deploy.sh` reaches the VM the same way as the startup script. Run the startup script again before the next deploy, or the workflow calls the old one.

## Timing VMs

`timing.tf` can add tiny VMs (e2-micro) in other regions, so the page can time you from more than one place. `timing_zones` is empty by default and then nothing in that file exists. To add a second and third VM:

```hcl
timing_zones = ["europe-west1-b", "asia-southeast1-a"]
```

Each zone gets 1 VM, a static IPv4 and IPv6 address, and a subnet (`10.10.1.0/24`, `10.10.2.0/24`, in list order, so add to the end only). They open 80/tcp and 443/tcp, and 22/tcp from IAP. They have no service account, no startup script and no logs. `tofu output timing_addresses` prints the addresses.

This is the machines only. What runs on them, how it gets there and which `miiror.com` names point at them is a later ticket.

Cost: each VM is billed all month whether or not anyone visits. Roughly 7 to 9 USD a month for the e2-micro (it varies by region), about 1 for the disk and about 4 for the IPv4 address. Call it 12 to 14 USD a month for each zone in the list, before traffic. These are list prices from memory, so check Google's price list before adding zones.

## Timing servers

`run.tf` makes `miiror-timing`, a Cloud Run service, in 9 regions: `us-west1`, `us-central1`, `us-east4`, `europe-west1`, `europe-north1`, `asia-northeast1`, `asia-southeast1`, `southamerica-east1` and `australia-southeast1`. Each answers `GET /t` with an empty 204 and the header `Access-Control-Allow-Origin: https://<domain>`. Everything else is a 404. The page times them from your browser (`web/README.md`, "Region timing").

The service is stock nginx, pinned by digest, with the config in `files/timing-nginx.conf.tftpl`. `tests/timing_nginx_test.sh` runs that config in a real nginx and checks the answers.

### Cost

Check these against Google's price list before the first apply. They are list prices for request-based billing, from memory.

- **Idle: 0.** Every service scales to 0 and nothing is billed while no request is in flight. The domain mappings and their certificates are free.
- **Normal use: about 0.** One visit makes 21 requests (3 to each of 7 regions), each a few milliseconds of CPU. The project's free allowance is 2 million requests and 180,000 vCPU-seconds a month, which is about 95,000 visits. Past that, requests cost about 0.40 USD a million: 100,000 more visits is under 1 USD.
- **Under abuse: not 0, and not capped by a budget.** The endpoint is public and anyone can call it in a loop. What caps it is `max_instance_count = 2`: at most 2 instances a region, 18 in all. If someone kept all 18 busy for a month, CPU and memory would come to roughly 1,100 USD, and each instance can serve thousands of requests a second at 0.40 USD a million on top. Nothing in this repo alerts on that. Before `timing_names` is set, add a billing budget with an alert on the project by hand (a budget lives on the billing account, which this code doesn't manage), and lower `max_instance_count` to 1 if 2 is more than the page needs.

What keeps rule 2:

- nginx writes no access log and no error log.
- Cloud Run writes its own request log, with your address, to Cloud Logging. `google_logging_project_exclusion.timing` drops every Cloud Run line in the project before it is stored. The services wait for it. `static_checks.sh` fails if it goes. The exclusion acts on this project's own log bucket. A log sink set on the organisation or folder above the project is outside this code and would still get a copy, so check there is none before the first apply: `gcloud logging sinks list --organization <id>`.
- The service runs as `miiror-timing`, an account that is granted nothing.
- Nobody is granted the right to call it. The caller check is switched off on the service instead, so no grant names everyone.

### The names

Set `timing_names = true` to put `t-<region>.<domain>` on the services. Before you do:

1. Verify the domain for the Google account that runs `tofu`: `gcloud domains verify miiror.com`. Search Console gives you a TXT record. The edge's DNS can't serve an arbitrary TXT record yet, so verify while the domain's DNS is still at the old host. After that it needs a change to `edge/dns` first.
2. Check the organisation lets a service switch its caller check off (`constraints/run.managed.requireInvokerIam` not enforced).

Then `tofu apply`, and run the startup script again on the VM so the edge gets `TIMING_HOSTS` (see "Day to day"). The edge's DNS answers each name with a CNAME to `ghs.googlehosted.com` and its policy lets the page call them. Google's certificate for a new name takes from 15 minutes to a day.

### 2 regions have no name

Cloud Run's domain mappings exist in 10 regions. São Paulo and Sydney aren't among them. Those 2 services run and answer on their `run.app` address (`tofu output timing_servers`), but the page only calls `miiror.com`, so it doesn't ask them. It times 7 regions.

Google's other way to name them is a load balancer with a serverless backend. `static_checks.sh` bans every load balancer resource, to keep one from ever landing in front of the edge. One in front of a timing server would hide nothing, since a timing server reads nothing. But loosening that check is a decision for a person, so it isn't made here. The other way is a VM from `timing.tf` in each of the 2 regions, running the same nginx config behind its own certificate.

## Checks

CI (`.github/workflows/infra.yml`) runs these on every PR that touches `infra`:

```sh
tofu fmt -check -recursive
tofu init -backend=false
tofu validate
tofu test
bash tests/static_checks.sh   # no load balancer or CDN, no IAM grant beyond the 11 listed, no logs (and Cloud Run's are dropped), no key, the unit keeps what the SYN capture needs
bash tests/deploy_test.sh     # miiror-deploy: hashes, health check, rollback
bash tests/log_ttl_test.sh    # miiror-log-ttl: prunes while the edge is down
bash tests/timing_nginx_test.sh  # the timing servers' nginx config, in a real nginx: 204, one origin, no cookie, no log
bash tests/trackers_sync_test.sh   # miiror-trackers-sync: copies the snapshot, waits for a deploy, touches nothing else
shellcheck files/*.sh tests/*.sh
```

# infra

OpenTofu for the miiror GCP project. miiror has its own project, apart from the one that holds the wiive database. See `AGENTS.md` at the repo root for the 9 rules.

## What it makes

| File | What |
|---|---|
| `network.tf` | one VPC, one dual-stack subnet, a static IPv4 and IPv6 address, firewall rules |
| `vm.tf` | one e2-small Debian 12 VM, `miiror-edge`, and its startup script |
| `storage.tf` | one private bucket, and the VM's service account that can read it and nothing else |
| `deploy.tf` | Workload Identity Federation for GitHub Actions, and the deploy service account |
| `files/` | the startup script, the systemd unit, the journal cap and `miiror-deploy` |
| `tests/` | plan-time checks, run with `tofu test`. They need no GCP credentials |

Open ports, from anywhere, on IPv4 and IPv6: 80/tcp, 443/tcp, 53/udp, 53/tcp. SSH is 22/tcp from Google's IAP range only.

There is no load balancer and no Cloud CDN, and there can't be. Either would end TLS before the edge and hide your handshake, which is one of the things the page shows you. CI fails if one is added.

## What it keeps off

These are off because of rule 2 in `AGENTS.md`: the edge keeps request logs for `logTtlHours` and nothing else.

- No VPC flow logs and no firewall logs. Both would record visitor addresses outside the edge's log TTL.
- No logging or monitoring agent on the VM, and the VM's service account couldn't write to Cloud Logging if there were one.
- The edge logs to the VM's journal only. The startup script caps the journal at `log_ttl_hours` (default 24, the same number the edge is given as `MIIROR_LOG_TTL_HOURS`).
- `miiror-deploy` never prints the journal, so no request log line reaches a GitHub Actions log.

## The bucket

`<project id>-assets`, private, with 3 prefixes:

| Prefix | What | Who writes it |
|---|---|---|
| `fonts/` | the licensed font files. Never in this repo | the founder, by hand |
| `datasets/` | the location database and the tracker snapshot | `jobs` |
| `releases/<commit sha>/` | `edge` and `web.tar.gz`. Deleted after 30 days | the deploy workflow |

## How a deploy works

`.github/workflows/deploy.yml` runs on a push to `main` that touches `edge`, `web` or `contract`, or by hand.

1. It builds `edge` (static, linux/amd64) and `web`.
2. It gets a short-lived Google token through Workload Identity Federation. Only `wiiveai/miiror` on `main` can get one. There is no service account key.
3. It uploads both to `releases/<commit sha>/`. The deploy account can create objects there and nowhere else.
4. It runs `sudo miiror-deploy <commit sha>` on the VM over SSH through IAP. That copies the release, the fonts and the datasets from the bucket, points `/opt/miiror/current` at the release and restarts `miiror-edge`.

The unit runs as the user `miiror`, not root, with `CAP_NET_RAW` and `CAP_NET_BIND_SERVICE` and no other capability.

The workflow skips itself until the repository variables in step 5 below are set.

### What the edge is given

`/etc/miiror/edge.env`:

| Variable | Value |
|---|---|
| `MIIROR_DOMAIN` | the `domain` variable |
| `MIIROR_PUBLIC_IPV4`, `MIIROR_PUBLIC_IPV6` | the static addresses, for its DNS answers |
| `MIIROR_LOG_TTL_HOURS` | the `log_ttl_hours` variable |
| `MIIROR_WEB_ROOT` | `/opt/miiror/current/web` |
| `MIIROR_DATASETS_DIR` | `/opt/miiror/datasets` |
| `MIIROR_STATE_DIR` | `/var/lib/miiror`, the one path it can write, for TLS certificates |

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
gcloud auth application-default login
tofu init -backend-config="bucket=miiror-prod-tfstate"
tofu plan
tofu apply
```

The apply turns on the APIs it needs. If it fails on an API that was enabled seconds earlier, run it again.

### 5. Set the repository variables

`tofu output github_variables` prints 5 values. Set each as a repository variable (Settings, Secrets and variables, Actions, Variables). None is a secret.

`GCP_PROJECT_ID`, `GCP_ZONE`, `GCP_BUCKET`, `GCP_DEPLOY_SERVICE_ACCOUNT`, `GCP_WORKLOAD_IDENTITY_PROVIDER`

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

Do this after the first deploy, once the edge answers on port 53:

```sh
dig @<ipv4 output> miiror.com NS +norecurse
```

### 8. First deploy

Run the `deploy` workflow by hand from the Actions tab. Until it has run once, the VM has no edge binary and `miiror-edge` stays idle.

## Day to day

- SSH: `gcloud compute ssh miiror-edge --tunnel-through-iap --project miiror-prod --zone <zone>`. You need `roles/iap.tunnelResourceAccessor` and `roles/compute.osAdminLogin`.
- A change to the startup script updates the VM's metadata without replacing the VM. It takes effect on the next boot, or now: `sudo google_metadata_script_runner startup`.
- If the VM is replaced, its addresses stay. Run the `deploy` workflow again to put the edge back.
- Roll back: `sudo miiror-deploy <older commit sha>` on the VM. Releases stay in the bucket for 30 days.

## Checks

CI (`.github/workflows/infra.yml`) runs these on every PR that touches `infra`:

```sh
tofu fmt -check -recursive
tofu init -backend=false
tofu validate
tofu test
```

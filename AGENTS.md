# miiror

miiror.com is a one-page site that shows a visitor what a website learns about them without asking, then points them to wiive. It demonstrates tracking and must never become a tracker.

## Layout

| Path | What |
|---|---|
| `prototype/index.html` | the approved single-file design. The look, copy, particle scenes and section order here are the spec for `web` |
| `contract/readout.schema.json` | the one JSON response the edge returns per visit. `web` and `edge` both build against it |
| `web` | the client: Vite and TypeScript, no framework, no third-party scripts, fonts or analytics tags |
| `edge` | the Go service on the VM: ends TLS itself, answers `/api/readout`, runs the authoritative DNS and traceroute |
| `jobs` | batch jobs that refresh the location database and the tracker snapshot |
| `infra` | OpenTofu for the GCP project |
| `tools` | `gcs-put.sh`, the one upload script the 3 workflows that hold a Google token run |

## Guardrails

Each one is a launch blocker. A PR that breaks one does not merge.

1. Everything the visitor generates (fingerprint, recording, typed text, precise position, dropped files) stays in their browser. No request carries it.
2. The edge keeps request logs for `logTtlHours` and nothing else. No fingerprint store unless the visitor opts in to an anonymous count.
3. Every value shown comes from a real signal or a named public dataset. A guess is labelled "a guess". A missing signal is hidden.
4. Precise location, camera, motion and clipboard reads happen only after a button press and the browser's own prompt.
5. No attacks: no cross-site leaks, no hidden autofill fields, no reading other sites' data, nothing that exploits a browser bug.
6. No feature takes a name, email or handle and returns information about a person.
7. The share card never shows location, employer, device ID, typed text or accessibility settings, and its art is the same for everyone.
8. Accessibility settings and the employer network show on the page only, never in a share, a URL or a log line.
9. This repo is the source the page links to. What ships is what is here.

## Rules

- A PR names one Linear issue, `WII-123`, in its branch, title or body.
- No real person's name, email, phone number or address in code, fixtures, commits or PR text. Use `user-A`. Use documentation ranges for addresses: `203.0.113.0/24`, `2001:db8::/32`.
- Font files are licensed and are never committed. `.gitignore` blocks them. The deploy copies them from a private bucket.
- The client makes requests only to `miiror.com` and its own subdomains. A test in `web` fails the build on any other host.
- Copy on the page follows the prototype: contractions, digits for numbers, short sentences, "wiive" in lowercase with no plural.
- Write tests for what you change, and run them before you push.

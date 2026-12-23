# web

The miiror.com client: Vite and TypeScript, no framework, nothing loaded from another host. It's built from `prototype/index.html`. See `AGENTS.md` at the repo root for the 9 rules.

## Commands

| Command | What |
|---|---|
| `pnpm --filter @miiror/web dev` | serves the page with a fixture readout, trace and DNS answer, so it works with no edge |
| `pnpm --filter @miiror/web build` | typechecks, runs the host test, writes `web/dist` |
| `pnpm --filter @miiror/web test` | Vitest: signal readers, device ID hash, readout parsing, host rules |
| `pnpm --filter @miiror/web test:e2e` | Playwright, 2 projects. `dev`: the dev server, all 9 sections at 1440 x 900 and 390 x 844, broken readouts, no WebGL, reduced motion. `dist`: builds, then serves `web/dist` with the edge's own Content-Security-Policy and fails on any violation |
| `pnpm --filter @miiror/web test:privacy` | Builds the page and the edge, runs the real edge binary with a throwaway certificate, and drives the built page through a full visit as `https://miiror.com`. Fails if any request carries what the visitor made or goes to a host that isn't ours. Needs Go and `openssl`. See "Nothing leaves the browser" |
| `pnpm --filter @miiror/web gen:readout` | rewrites `src/readout/types.gen.ts` from the contract |
| `pnpm --filter @miiror/web gen:og` | redraws `public/og.png`, the one image every link preview uses |

## Layout

| Path | What |
|---|---|
| `src/particles` | the WebGL layer and its 6 shapes, and `still.ts`, the 2D layer that stands in when WebGL is missing, lost or won't build |
| `src/signals` | one file per browser signal, plus the device ID hash |
| `src/fingerprint` | sections 03 and 04: the 2-read noise check, the 8-part device ID, the reveal rules, the laptop-age table (`machines.ts`) and the rarity estimate (`rarity.ts`) |
| `src/rarity` | the opt-in count: the one button that sends anything, and all it sends is SHA-256(salt:ID) |
| `src/sections` | `s01` to `s09`, the footer and the scroll tracker |
| `src/replay` | the in-memory recorder, the replay and the typing rhythm box |
| `src/share` | the share card, its 2 buttons, and the press-and-hold image for in-app browsers |
| `src/meta` | the Meta export reader for section 08: a zip reader, the parser, the worker and the download guide. The file never leaves the tab |
| `src/ui` | hud, rail, toast, hesitation label |
| `src/readout` | the request to `GET /api/readout`, checked against the contract |
| `src/timing` | section 02, step 2: times the timing servers and narrows the circle. See "Region timing" |
| `src/trackers` | section 05's data: the referrer match, the snapshot files under `/data/trackers/`, and the words made from them |
| `src/live` | the calls that follow the readout: the one-time DNS name, `/api/dns/<token>`, `/api/trace` and the count beacons |
| `fixtures/readout.json` | what the dev server answers on `/api/readout` |
| `fixtures/timings.json` | round-trip times from 5 cities, for the narrowing tests. Modelled for now, not recorded |
| `fixtures/trackers` | a made-up tracker snapshot the dev server answers on `/data/trackers/` |
| `fixtures/live.ts` | the dev server's `/api/trace`, `/api/dns/<token>` and `/api/count/<event>`, from `trace.json` and `dns.json` |
| `fixtures/meta` | a Meta export with made-up businesses, for the tests |

## The readout

The page asks for `/api/readout` once. `src/readout/parse.ts` checks the answer against `contract/readout.schema.json` and drops any field that doesn't fit. A row that needs a missing field is hidden. With no edge at all, the page still runs on what the browser gives it.

`src/readout/sane.ts` then removes what fits the contract but can't be true: a negative radius, a latitude over 90, 0 hops, a place with no dataset named. Nothing is clamped. A value we changed would be a guess with no label.

## After the readout

`src/live/api.ts` is the only other file that sends anything, and `tests/hosts.test.ts` lists each call it may make.

| Call | When | What the page does with it |
|---|---|---|
| `https://<token>.d.<page host>/x` | the readout has `dns.token` | nothing. It makes the visitor's resolver ask our DNS server |
| `GET /api/dns/<token>` | right after | 03's DNS line, only when the answer names a provider |
| `GET /api/trace` | once, when there's a readout | 02's route panel. Hidden on any answer but a 200 with hops |
| `POST /api/count/<event>` | visit, shared link, section 07, share tap, wiive click | nothing. Once each per page load, no body |

What comes back is drawn on the page and kept in memory. It never goes on the share card, into a URL or into storage.

In dev nothing listens at the one-time name, so that one request fails in the console. The DNS line still shows, from `fixtures/dns.json`.

## Region timing

Section 02, step 2. When you reach the section, your browser times `GET /t` on each timing server (`infra/run.tf`). The requests are empty: no body, no query, no cookie, no referrer. The answer is an empty 204. The times stay in the tab.

1. **Time.** 3 requests to each region, one after the other. The 1st pays for the DNS lookup and the handshake, so it's dropped. The smaller of the other 2 is kept, because delay only ever adds. A region whose 1st request fails, or that never answers with a 204, is skipped. The count on the page is the number that answered.
2. **Bound.** Nothing is faster than light in a vacuum, just under 300 km in a millisecond. A round trip of `t` ms is there and back, so the server is at most `t x 150` km away, plus 50 km because we know the region's town and not its building. That's a ceiling, not an estimate. Fibre is a third slower and routes bend, so the real distance is smaller, often much smaller. The ceiling isn't set at the speed of fibre, because a radio or satellite link beats fibre, and a ceiling a real signal can beat would put you outside the circle.
3. **Allow for the clock.** Browsers round their clock so pages can't fingerprint with it: to 0.1 ms, to 1 ms, or to 100 ms with the strictest settings. A rounded clock can say a round trip was shorter than it was. So the page reads the clock's step off the clock (the smallest gap between 2 different readings) and adds it to every time before working out a distance.
4. **Intersect.** You're inside every one of those discs, and inside the network circle from the location database. `narrow.ts` fills the smallest of them with 8,193 points, keeps each point that is in all the others or within one grid gap of being so, draws a circle around what's left and widens it by one grid gap. Keeping the near misses is what makes the circle safe: a thin overlap can slip between grid points, and testing the points alone would cut its tips off. A test tries 1,300 places with every signal at the speed of light and fails if one lands outside its circle.
5. **Show.** If that circle is smaller than the one on the page, the ring shrinks to it. If the timings rule nothing out, the page says so and the ring stays. If no point of the network circle fits the timings, the page says that too.

A ceiling at the speed of light is loose. A 20 ms round trip only says "within 3,050 km". So against a city-level network circle the timings usually change nothing, and the page says so. They help when the network circle is country-sized, or when there isn't one, and then only if a region is near you.

7 of the 9 regions are asked. Cloud Run can't give São Paulo or Sydney a `miiror.com` name (see `infra/README.md`), and the page only calls `miiror.com`. `regions.ts` marks them `mapped: false`.

With reduced motion the list and the ring appear once, in their end state.

In dev and preview the server stands in for the regions at `/t/<region>`, with made-up delays.

`fixtures/timings.json` is modelled, because the servers didn't exist when it was written. Once they do, run `node scripts/record-timings.ts <city> <lat> <lon>` from a machine in each city and replace the entries.

After a contract change, run `gen:readout`. A test fails until you do.

## Tests that guard the rules

| File | What fails it |
|---|---|
| `tests/hosts.test.ts` | a host that isn't ours, a second caller of `fetch`, any storage API |
| `tests/guardrails.test.ts` | a new way to send or store, a write to the address bar, a read of the section 06 text outside `replay/typing.ts`, a permission read outside a click, anything on the share card but its fixed words and bare counts |
| `e2e/built/guardrails.spec.ts` | a real visit to the built page where a request, the URL, storage or the card carries what was typed, the device ID, the employer or an accessibility setting |
| `e2e/built/csp.spec.ts` | any Content-Security-Policy violation under the policy in `edge/server/server.go` |
| `tests/workflow.test.ts` | an action in `web.yml` that isn't `actions/*` pinned to a commit |

## Nothing leaves the browser

`privacy/nothing-leaves.spec.ts` is the proof for rule 1, and the `privacy` workflow runs it on every pull request. Its job is `nothing-leaves`, so the check is named `privacy / nothing-leaves`.

1. `privacy/start-edge.ts` builds `web/dist` and the edge, and makes a certificate for `miiror.com`, `*.miiror.com` and `*.d.miiror.com`. Chromium is told that those names are this machine (`--host-resolver-rules`), so every URL in the run is the one a visitor's browser would ask for.
2. The visit walks the 9 sections, allows a fake position, types in section 06, reveals it, plays the replay, copies, drops a zip and picks a JSON file from the Meta fixture, and downloads and shares the card. It runs with reduced motion and forced colours on.
3. Every request from the page and its worker is recorded, and the run fails if any of them:
   - names a host that isn't `miiror.com` or under it
   - has a body (the page sends none). Playwright can't read a `Blob` or stream body, so `content-length` counts too, and a POST that states no length fails
   - holds, as text, URL-encoded, base64 or hex, in the URL, a header or the body: the typed string, the fake coordinates, the device ID, a replay event or any accessibility setting
   - holds a 24-byte stretch of the dropped file or zip, or a business name from it
   The run also fails on any use of `RTCPeerConnection`: WebRTC reaches any host, the policy doesn't stop it and Playwright sees no request.
4. The edge's own log and counts file get the same search.
5. 3 more tests plant leaks on purpose (the typed string sent to our own edge, `Blob`, form and stream bodies, and a WebRTC connection) and check that each is caught, so a check that has stopped working fails the run.

The page has no rrweb. What the replay records is pointer points and marks, so the search looks for rrweb's field names and for the sentences the marks are made of. The timing servers are Cloud Run in production, so the edge in this run has no `/t` and the browser logs a CORS error for each. The test leaves those out and nothing else.

## Fonts

The typefaces are licensed and never committed. The build points at these 4 files, and the deploy copies them into `dist/fonts/`:

- `/fonts/ApercuPro-Regular.otf`
- `/fonts/ApercuPro-Medium.otf`
- `/fonts/ApercuPro-Bold.otf`
- `/fonts/PPAgrandir-GrandHeavy.otf`

Without them the page falls back to system type. To see the real type in dev, put the files in `web/public/fonts/`. `.gitignore` keeps them out of the repo.

## The tracker snapshot

Section 05 shows the companies with code on the site the visitor came from. The data is the snapshot `jobs/trackers` builds, which the edge serves from the page's own origin under `/data/trackers/`.

1. The page reads the referrer's host from `document.referrer`. With none, it fetches `_meta.json` and `_top.json` and shows a typical news, shopping or social site, and says so.
2. With one, it fetches `_meta.json` and `_sites.json` and matches the host against the list in the browser (`src/trackers/match.ts`): `www.news.example` finds `news.example`.
3. On a match it fetches that one site file, `ne/news.example.json`. That path is the only place the page sends the site's name. With no match, the page sends nothing about the referrer and falls back to `_top.json`. The browser itself names the referring site to the edge in the `Referer` header of the page load, before any of this runs. The edge doesn't log it, and the section's copy says both things.

The scene draws 8 companies at most, largest share first. Company, category, what it collects and the server place all come from the snapshot, and the sentences for what a company collects are the ones in `_meta.json`. `_meta.json`'s `line` is the CC BY 4.0 credit. It prints in section 05 and in the footer. With no snapshot the section names no company.

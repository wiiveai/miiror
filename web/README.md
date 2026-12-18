# web

The miiror.com client: Vite and TypeScript, no framework, nothing loaded from another host. It's built from `prototype/index.html`. See `AGENTS.md` at the repo root for the 9 rules.

## Commands

| Command | What |
|---|---|
| `pnpm --filter @miiror/web dev` | serves the page with a fixture readout, so it works with no edge |
| `pnpm --filter @miiror/web build` | typechecks, runs the host test, writes `web/dist` |
| `pnpm --filter @miiror/web test` | Vitest: signal readers, device ID hash, readout parsing, host rules |
| `pnpm --filter @miiror/web test:e2e` | Playwright: 1440 x 900 and 390 x 844, all 9 sections |
| `pnpm --filter @miiror/web gen:readout` | rewrites `src/readout/types.gen.ts` from the contract |

## Layout

| Path | What |
|---|---|
| `src/particles` | the WebGL layer and its 6 shapes |
| `src/signals` | one file per browser signal, plus the device ID hash |
| `src/sections` | `s01` to `s09`, the footer and the scroll tracker |
| `src/replay` | the in-memory recorder, the replay and the typing rhythm box |
| `src/share` | the share card and its 2 buttons |
| `src/ui` | hud, rail, toast, hesitation label |
| `src/readout` | the one request to `GET /api/readout`, checked against the contract |
| `src/timing` | section 02, step 2: times the timing servers and narrows the circle. See "Region timing" |
| `fixtures/readout.json` | what the dev server answers on `/api/readout` |
| `fixtures/timings.json` | round-trip times from 5 cities, for the narrowing tests. Modelled for now, not recorded |

## The readout

The page asks for `/api/readout` once. `src/readout/parse.ts` checks the answer against `contract/readout.schema.json` and drops any field that doesn't fit. A row that needs a missing field is hidden. With no edge at all, the page still runs on what the browser gives it.

After a contract change, run `gen:readout`. A test fails until you do.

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

## Fonts

The typefaces are licensed and never committed. The build points at these 4 files, and the deploy copies them into `dist/fonts/`:

- `/fonts/ApercuPro-Regular.otf`
- `/fonts/ApercuPro-Medium.otf`
- `/fonts/ApercuPro-Bold.otf`
- `/fonts/PPAgrandir-GrandHeavy.otf`

Without them the page falls back to system type. To see the real type in dev, put the files in `web/public/fonts/`. `.gitignore` keeps them out of the repo.

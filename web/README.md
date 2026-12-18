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
| `src/trackers` | section 05's data: the referrer match, the snapshot files under `/data/trackers/`, and the words made from them |
| `fixtures/readout.json` | what the dev server answers on `/api/readout` |
| `fixtures/trackers` | a made-up tracker snapshot the dev server answers on `/data/trackers/` |

## The readout

The page asks for `/api/readout` once. `src/readout/parse.ts` checks the answer against `contract/readout.schema.json` and drops any field that doesn't fit. A row that needs a missing field is hidden. With no edge at all, the page still runs on what the browser gives it.

After a contract change, run `gen:readout`. A test fails until you do.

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

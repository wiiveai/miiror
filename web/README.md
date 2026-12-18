# web

The miiror.com client: Vite and TypeScript, no framework, nothing loaded from another host. It's built from `prototype/index.html`. See `AGENTS.md` at the repo root for the 9 rules.

## Commands

| Command | What |
|---|---|
| `pnpm --filter @miiror/web dev` | serves the page with a fixture readout, so it works with no edge |
| `pnpm --filter @miiror/web build` | typechecks, runs the host test, writes `web/dist` |
| `pnpm --filter @miiror/web test` | Vitest: signal readers, device ID hash, readout parsing, host rules |
| `pnpm --filter @miiror/web test:e2e` | Playwright, 2 projects. `dev`: the dev server, all 9 sections at 1440 x 900 and 390 x 844, broken readouts, no WebGL, reduced motion. `dist`: builds, then serves `web/dist` with the edge's own Content-Security-Policy and fails on any violation |
| `pnpm --filter @miiror/web gen:readout` | rewrites `src/readout/types.gen.ts` from the contract |

## Layout

| Path | What |
|---|---|
| `src/particles` | the WebGL layer and its 6 shapes, and `still.ts`, the 2D layer that stands in when WebGL is missing, lost or won't build |
| `src/signals` | one file per browser signal, plus the device ID hash |
| `src/sections` | `s01` to `s09`, the footer and the scroll tracker |
| `src/replay` | the in-memory recorder, the replay and the typing rhythm box |
| `src/share` | the share card and its 2 buttons |
| `src/ui` | hud, rail, toast, hesitation label |
| `src/readout` | the one request to `GET /api/readout`, checked against the contract |
| `fixtures/readout.json` | what the dev server answers on `/api/readout` |

## The readout

The page asks for `/api/readout` once. `src/readout/parse.ts` checks the answer against `contract/readout.schema.json` and drops any field that doesn't fit. A row that needs a missing field is hidden. With no edge at all, the page still runs on what the browser gives it.

`src/readout/sane.ts` then removes what fits the contract but can't be true: a negative radius, a latitude over 90, 0 hops, a place with no dataset named. Nothing is clamped. A value we changed would be a guess with no label.

After a contract change, run `gen:readout`. A test fails until you do.

## Tests that guard the rules

| File | What fails it |
|---|---|
| `tests/hosts.test.ts` | a host that isn't ours, a second caller of `fetch`, any storage API |
| `tests/guardrails.test.ts` | a new way to send or store, a write to the address bar, a read of the section 06 text outside `replay/typing.ts`, a permission read outside a click, anything on the share card but its fixed words and bare counts |
| `e2e/built/guardrails.spec.ts` | a real visit to the built page where a request, the URL, storage or the card carries what was typed, the device ID, the employer or an accessibility setting |
| `e2e/built/csp.spec.ts` | any Content-Security-Policy violation under the policy in `edge/server/server.go` |
| `tests/workflow.test.ts` | an action in `web.yml` that isn't `actions/*` pinned to a commit |

## Fonts

The typefaces are licensed and never committed. The build points at these 4 files, and the deploy copies them into `dist/fonts/`:

- `/fonts/ApercuPro-Regular.otf`
- `/fonts/ApercuPro-Medium.otf`
- `/fonts/ApercuPro-Bold.otf`
- `/fonts/PPAgrandir-GrandHeavy.otf`

Without them the page falls back to system type. To see the real type in dev, put the files in `web/public/fonts/`. `.gitignore` keeps them out of the repo.

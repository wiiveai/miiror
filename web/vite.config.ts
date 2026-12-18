import { existsSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { fixtureTrackers } from './scripts/fixture-trackers.ts';
import { fixtureLive } from './fixtures/live.ts';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/** Dev and preview answer GET /api/readout from a fixture, so the page works with no edge. */
function fixtureReadout(): Plugin {
  const serve = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if ((req.url ?? '').split('?')[0] !== '/api/readout') return next();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(readFileSync(here('./fixtures/readout.json')));
  };
  return {
    name: 'miiror-fixture-readout',
    configureServer(server) { server.middlewares.use(serve); },
    configurePreviewServer(server) { server.middlewares.use(serve); },
  };
}

/**
 * The typefaces are licensed and never committed. The build always points at /fonts/.
 * The dev server drops the @font-face rules unless the files are in public/fonts,
 * so a checkout with no fonts falls back to system type with no failed requests.
 */
function fontsWhenPresent(): Plugin {
  let dev = false;
  return {
    name: 'miiror-fonts-when-present',
    enforce: 'pre',
    configResolved(config) { dev = config.command === 'serve'; },
    transform(_code, id) {
      if (!dev || !id.split('?')[0].endsWith('/styles/fonts.css')) return null;
      return existsSync(here('./public/fonts/ApercuPro-Regular.otf')) ? null : { code: '', map: null };
    },
  };
}

/**
 * Dev and preview stand in for the timing servers: GET /t/<region> answers an empty 204 after a made-up delay.
 * The delays are roughly what Dallas, the fixture readout's city, would see. On miiror.com the page asks the real ones.
 */
const DEV_DELAYS_MS: Record<string, number> = {
  'us-central1': 24, 'us-east4': 38, 'us-west1': 52, 'europe-west1': 118, 'europe-north1': 142, 'asia-northeast1': 150, 'asia-southeast1': 230,
};
function fixtureTiming(): Plugin {
  const serve = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const m = /^\/t\/([a-z0-9-]+)$/.exec((req.url ?? '').split('?')[0]);
    if (!m) return next();
    const delay = DEV_DELAYS_MS[m[1]];
    if (delay == null) { res.statusCode = 404; res.end(); return; }
    setTimeout(() => { res.statusCode = 204; res.setHeader('Cache-Control', 'no-store'); res.end(); }, delay);
  };
  return {
    name: 'miiror-fixture-timing',
    configureServer(server) { server.middlewares.use(serve); },
    configurePreviewServer(server) { server.middlewares.use(serve); },
  };
}

export default defineConfig({
  plugins: [fixtureReadout(), fixtureLive(), fixtureTrackers(), fixtureTiming(), fontsWhenPresent()],
  build: { target: 'es2022' },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});

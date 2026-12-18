// Serves web/dist the way the edge does: same Content-Security-Policy, same nosniff, same referrer policy,
// and the fixture readout on /api/readout. Used by the `dist` Playwright project.
import { readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureLive } from '../fixtures/live.ts';
import { fixtureTiming } from '../fixtures/timing.ts';
import { fixtureMap } from '../scripts/fixture-map.ts';
import { fixtureTrackers } from '../scripts/fixture-trackers.ts';
import { edgeHeaders } from './edge-headers.ts';

type Handler = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
/** The same stand-ins the dev server and `vite preview` use for the edge's other routes, so the built page is tested against the same answers. */
const standIns: Handler[] = [];
const fakeServer = { middlewares: { use: (h: Handler) => standIns.push(h) } };
for (const plugin of [fixtureLive(), fixtureTrackers(), fixtureTiming(), fixtureMap()]) (plugin.configurePreviewServer as (s: unknown) => void)(fakeServer);

const dist = fileURLToPath(new URL('../dist', import.meta.url));
const fixture = readFileSync(fileURLToPath(new URL('../fixtures/readout.json', import.meta.url)));
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.otf': 'font/otf', '.txt': 'text/plain; charset=utf-8',
};
const headers = edgeHeaders();
const port = Number(process.argv[2] ?? 4174);

createServer((req, res) => {
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  const serve = (i: number): void => {
    if (i < standIns.length) return standIns[i](req, res, () => serve(i + 1));
    answer(req, res);
  };
  serve(0);
}).listen(port, () => console.log(`miiror dist on http://localhost:${port}`));

function answer(req: IncomingMessage, res: ServerResponse): void {
  const path = decodeURIComponent((req.url ?? '/').split('?')[0]);
  if (path === '/api/readout') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(fixture);
    return;
  }
  const file = normalize(join(dist, path === '/' ? 'index.html' : path));
  try {
    if (!file.startsWith(dist) || path.startsWith('/api/') || !statSync(file).isFile()) throw new Error('not found');
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 page not found\n');
  }
}

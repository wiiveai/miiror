import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const dir = fileURLToPath(new URL('../fixtures/trackers/', import.meta.url));
const FILE = /^(?:_(?:top|sites|meta)|[a-z0-9][a-z0-9.-]\/[a-z0-9][a-z0-9.-]*)\.json$/;

/** Dev and preview answer /data/trackers/ from fixtures/trackers, the way the edge answers it from TRACKERS_DIR. */
export function fixtureTrackers(): Plugin {
  const serve = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const path = (req.url ?? '').split('?')[0];
    if (!path.startsWith('/data/trackers/')) return next();
    const name = path.slice('/data/trackers/'.length);
    let body: Buffer | null = null;
    if (FILE.test(name) && !name.includes('..')) try { body = readFileSync(dir + name); } catch { /* 404 below */ }
    res.statusCode = body ? 200 : 404;
    res.setHeader('Content-Type', body ? 'application/json' : 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(body ?? '404 page not found\n');
  };
  return {
    name: 'miiror-fixture-trackers',
    configureServer(server) { server.middlewares.use(serve); },
    configurePreviewServer(server) { server.middlewares.use(serve); },
  };
}

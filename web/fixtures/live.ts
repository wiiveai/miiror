import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const EVENTS = ['visit', 'shared', 'section07', 'share', 'wiive'];

/**
 * Dev and preview answer the calls that follow the readout, the way the edge does:
 * GET /api/trace and GET /api/dns/<token> from fixtures, POST /api/count/<event> with an empty 204.
 * The token must be the one in fixtures/readout.json. The one-time name itself
 * (https://<token>.d.<host>/x) has no fake: nothing listens there in dev, and the page doesn't need its answer.
 */
export function fixtureLive(): Plugin {
  const token = (JSON.parse(readFileSync(here('./readout.json'), 'utf8')) as { dns?: { token?: string } }).dns?.token;
  const json = (res: ServerResponse, file: string) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    res.end(readFileSync(here(file)));
  };
  const status = (res: ServerResponse, code: number) => { res.statusCode = code; res.end(); };
  const serve = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const path = (req.url ?? '').split('?')[0];
    if (path === '/api/trace') return req.method === 'GET' ? json(res, './trace.json') : status(res, 405);
    if (path.startsWith('/api/dns/')) {
      if (req.method !== 'GET') return status(res, 405);
      return token && path === `/api/dns/${token}` ? json(res, './dns.json') : status(res, 404);
    }
    if (path.startsWith('/api/count/')) {
      if (req.method !== 'POST') return status(res, 405);
      return status(res, EVENTS.includes(path.slice('/api/count/'.length)) ? 204 : 404);
    }
    next();
  };
  return {
    name: 'miiror-fixture-live',
    configureServer(server) { server.middlewares.use(serve); },
    configurePreviewServer(server) { server.middlewares.use(serve); },
  };
}

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

/**
 * Dev and preview stand in for the timing servers: GET /t/<region> answers an empty 204 after a made-up delay.
 * The delays are roughly what Dallas, the fixture readout's city, would see. On miiror.com the page asks the real ones.
 */
const DEV_DELAYS_MS: Record<string, number> = {
  'us-central1': 24, 'us-east4': 38, 'us-west1': 52, 'europe-west1': 118, 'europe-north1': 142, 'asia-northeast1': 150, 'asia-southeast1': 230,
};
export function fixtureTiming(): Plugin {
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

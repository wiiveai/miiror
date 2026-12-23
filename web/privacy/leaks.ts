/** One request the browser made, as the suite saw it. */
export interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Buffer | null;
}

/** Something the visitor made that must never be in a request. `bytes` are matched against the raw body, `text` against the URL and headers too. */
export interface Needle {
  name: string;
  text?: string;
  bytes?: Buffer;
}

const forms = (s: string): string[] => [...new Set([s, encodeURIComponent(s), encodeURIComponent(s).toLowerCase(), Buffer.from(s).toString('base64'), Buffer.from(s).toString('hex')])];

/** Every way a request can carry a thing: raw, URL-encoded, base64, hex, and the same inside a body. Returns "<needle> in <request>" for each hit. */
export function findLeaks(seen: Seen[], needles: Needle[]): string[] {
  const hits: string[] = [];
  for (const r of seen) {
    const url = (() => { try { return decodeURIComponent(r.url); } catch { return r.url; } })();
    const head = [r.url, url, JSON.stringify(r.headers)].join('\n');
    const body = r.body ?? Buffer.alloc(0);
    for (const n of needles) {
      const found = (n.text !== undefined && forms(n.text).some((f) => head.includes(f) || body.includes(f)))
        || (n.bytes !== undefined && (body.includes(n.bytes) || head.includes(n.bytes.toString('latin1'))));
      if (found) hits.push(`${n.name} in ${r.method} ${r.url}`);
    }
  }
  return hits;
}

/** Windows of a file, 1 every `step` bytes, each `size` long: a request that carries any part of the file holds one of them whole. */
export function windows(file: Buffer, size = 24, step = 16): Buffer[] {
  const out: Buffer[] = [];
  for (let i = 0; i + size <= file.length; i += step) out.push(file.subarray(i, i + size));
  if (file.length >= size) out.push(file.subarray(file.length - size));
  return out;
}

const BODILESS = new Set(['GET', 'HEAD', 'OPTIONS']);
/**
 * Requests that carry a body. Playwright reads `null` for a Blob, a File in FormData or a stream, so `content-length` counts too,
 * and a request that could carry a body but states no length is counted as carrying one.
 */
export function withBody(seen: Seen[]): string[] {
  return seen.flatMap((r) => {
    const length = r.headers['content-length'];
    const empty = !r.body?.length && (length === undefined ? BODILESS.has(r.method) : Number(length) === 0);
    return empty ? [] : [`${r.method} ${r.url} ${length ?? 'unstated'} bytes`];
  });
}

const OURS = /^(?:[a-z0-9-]+\.)*miiror\.com$/;
/** Hosts that aren't miiror.com or a subdomain. data: and blob: never leave the browser, so they're skipped. */
export function foreignHosts(seen: Seen[]): string[] {
  return seen.flatMap((r) => {
    const u = new URL(r.url);
    return u.protocol === 'data:' || u.protocol === 'blob:' || OURS.test(u.hostname) ? [] : [u.href];
  });
}

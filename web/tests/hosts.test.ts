import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { REGIONS, timingUrl } from '../src/timing/regions';

// The client talks to miiror.com and its own subdomains and to nobody else.
// `pnpm build` runs this file first, so a foreign host fails the build.

const root = fileURLToPath(new URL('..', import.meta.url));
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(`${dir}/${d.name}`) : [`${dir}/${d.name}`]));
const sources = walk(`${root}src`).map((f) => [f.slice(root.length), readFileSync(f, 'utf8')] as const);
const html = readFileSync(`${root}index.html`, 'utf8');

const HOST = /(?:https?:|wss?:|["'(\s=])\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi;
const hostsIn = (text: string) => [...text.matchAll(HOST)].map((m) => m[1].toLowerCase());
const ours = (host: string) => host === 'miiror.com' || host.endsWith('.miiror.com');
// An XML namespace inside the inline noise texture. It's a name, and browsers never fetch it.
const NAMESPACES = ['www.w3.org'];
// Places a visitor can choose to go. Each may appear only as the href of a link in index.html.
const LINKS = ['wiive.it', 'github.com', 'cppa.ca.gov'];

describe('hosts', () => {
  it('finds the source files', () => expect(sources.length).toBeGreaterThan(40));

  it('names no host but miiror.com anywhere in src', () => {
    const foreign = sources.flatMap(([file, text]) => hostsIn(text).filter((h) => !ours(h) && !NAMESPACES.includes(h)).map((h) => `${file}: ${h}`));
    expect(foreign).toEqual([]);
  });

  it('names other hosts in index.html only as links to follow', () => {
    const anchors = [...html.matchAll(/<a\s[^>]*>/gi)].map((m) => m[0]);
    const outside = html.replace(/<a\s[^>]*>/gi, '');
    expect(hostsIn(outside).filter((h) => !ours(h))).toEqual([]);
    expect(anchors.flatMap(hostsIn).filter((h) => !ours(h) && !LINKS.includes(h))).toEqual([]);
  });

  it('loads no script, style, image, font or frame from index.html except its own', () => {
    const refs = [...html.matchAll(/<(?:script|link|img|iframe|source|video|audio|object|embed)\b[^>]*?\s(?:src|href)="([^"]*)"/gi)].map((m) => m[1]);
    expect(refs.filter((r) => !/^(\/(?!\/)|data:)/.test(r))).toEqual([]);
  });

  it('makes its requests in 2 places: the readout, and the empty timing requests', () => {
    const callers = sources.filter(([, text]) => /\bfetch\s*\(/.test(text)).map(([file]) => file).sort();
    expect(callers).toEqual(['src/readout/fetch.ts', 'src/timing/probe.ts']);
    expect(sources.find(([file]) => file === 'src/readout/fetch.ts')?.[1]).toMatch(/fetch\('\/api\/readout'/);
  });

  it('times only t-<region>.miiror.com/t, with no query, no body and no cookie', () => {
    const urls = REGIONS.map((r) => timingUrl(r, 'miiror.com'));
    expect(urls).toHaveLength(9);
    for (const u of urls) expect(u).toMatch(/^https:\/\/t-[a-z]+-[a-z]+[0-9]\.miiror\.com\/t$/);
    for (const r of REGIONS) expect(timingUrl(r, 'localhost')).toBe(`/t/${r.id}`);
    const probe = sources.find(([file]) => file === 'src/timing/probe.ts')![1];
    expect(probe.match(/\bfetch\s*\(/g)).toHaveLength(1);
    expect(probe).toMatch(/credentials: 'omit'/);
    expect(probe).toMatch(/referrerPolicy: 'no-referrer'/);
    expect(probe).not.toMatch(/method:|body:|headers:/);
    for (const u of urls) expect(u).not.toContain('?');
  });

  it('has no other way to send anything', () => {
    const SENDERS = /XMLHttpRequest|sendBeacon|WebSocket|EventSource|RTCPeerConnection|\.submit\(|new Image\(|importScripts|serviceWorker/;
    expect(sources.filter(([, text]) => SENDERS.test(text)).map(([file]) => file)).toEqual([]);
  });

  it('keeps nothing in the browser between visits', () => {
    const STORES = /localStorage|sessionStorage|indexedDB|document\.cookie|caches\./;
    expect(sources.filter(([, text]) => STORES.test(text)).map(([file]) => file)).toEqual([]);
  });
});

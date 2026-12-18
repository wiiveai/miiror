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
const LINKS = ['wiive.it', 'github.com', 'cppa.ca.gov', 'www.openstreetmap.org'];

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

  // Every request the page makes, as written in the source: the first argument of each call.
  const calls = (name: string) => sources.flatMap(([file, text]) =>
    [...text.matchAll(new RegExp(`\\b${name}\\s*\\(([^,)]*)([,)])`, 'g'))].map((m) => `${file} ${m[1].trim()}${m[2] === ',' ? ' +' : ''}`)).sort();

  it('fetches the readout, the trace, the DNS answer, the one-time name, the opt-in rarity count, the tracker snapshot, the map archive and the empty timing requests, and nothing else', () => {
    expect(calls('fetch')).toEqual([
      'src/live/api.ts \'/api/trace\' +',
      'src/live/api.ts `/api/dns/${token}` +',
      'src/live/api.ts `https://${token}.d.${location.hostname}/x` +',
      'src/map/pmtiles.ts MAP_URL +',
      'src/rarity/count.ts \'/api/rarity\' +',
      'src/readout/fetch.ts \'/api/readout\' +',
      'src/timing/probe.ts url +',
      'src/trackers/load.ts `/data/trackers/${name}` +',
    ]);
  });

  it('puts only a 40 character hex token in a host name or a path', async () => {
    const { askOneTimeName, fetchResolver, isToken } = await import('../src/live/api');
    const real = globalThis.fetch, seen: string[] = [];
    globalThis.fetch = ((url: string) => { seen.push(url); return Promise.reject(new Error('no network in this test')); }) as typeof fetch;
    try {
      for (const bad of ['', 'example.com/', '0123456789abcdef0123456789abcdef0123456', '0123456789ABCDEF0123456789abcdef01234567', '0123456789abcdef0123456789abcdef01234567.example.com', '../readout']) {
        expect(isToken(bad), bad).toBe(false);
        await askOneTimeName(bad);
        expect(await fetchResolver(bad)).toBeNull();
      }
      expect(isToken(undefined)).toBe(false);
      expect(seen).toEqual([]);
    } finally { globalThis.fetch = real; }
  });

  it('sends beacons from one place, with a path from a fixed list and no body', () => {
    // No second argument: the call closes right after the path.
    expect(calls('sendBeacon')).toEqual(['src/live/api.ts `/api/count/${event}`']);
    const api = sources.find(([file]) => file === 'src/live/api.ts')?.[1] ?? '';
    expect(api).toMatch(/export type CountEvent = 'visit' \| 'shared' \| 'section07' \| 'share' \| 'wiive';/);
    expect(api).toMatch(/export function count\(event: CountEvent\)/);
    expect(sources.filter(([, text]) => /sendBeacon/.test(text)).map(([file]) => file)).toEqual(['src/live/api.ts']);
  });

  it('sends the rarity count only from a click on its button', () => {
    const text = (file: string) => sources.find(([f]) => f === file)?.[1] ?? '';
    // sendCount is named in the file that defines it and in the one that owns the button, and nowhere else.
    expect(sources.filter(([, t]) => /\bsendCount\b/.test(t)).map(([f]) => f).sort()).toEqual(['src/rarity/count.ts', 'src/rarity/optin.ts']);
    // In optin.ts the only call is `send(`, and it sits inside the click listener.
    const optin = text('src/rarity/optin.ts');
    expect(optin.match(/\bsend\(/g)).toHaveLength(1);
    expect(optin).toMatch(/addEventListener\('click', async \(\) => \{[^}]*\bsend\(/);
    // Nothing in src/rarity can reach the signals, the fingerprint or the accessibility settings.
    for (const file of ['src/rarity/count.ts', 'src/rarity/optin.ts']) expect(text(file)).not.toMatch(/from '\.\.\/(signals|fingerprint|sections|replay|share)/);
  });

  it('reads the tracker snapshot from one call, always under /data/trackers/, with no cookie and no Referer', () => {
    const load = sources.find(([file]) => file === 'src/trackers/load.ts')?.[1] ?? '';
    const calls = load.match(/\bfetch\s*\([^\n]*/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^fetch\(`\/data\/trackers\/\$\{name\}`, \{ credentials: 'omit', referrerPolicy: 'no-referrer' \}\)/);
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

  it('reads the map from one file on this origin, by byte range, with no cookie and no Referer', () => {
    const pm = sources.find(([file]) => file === 'src/map/pmtiles.ts')![1];
    expect(pm).toMatch(/export const MAP_URL = '\/data\/map\/streets\.pmtiles';/);
    expect(pm.match(/\bfetch\s*\(/g)).toHaveLength(1);
    expect(pm).toMatch(/fetch\(MAP_URL, \{ credentials: 'omit', referrerPolicy: 'no-referrer', headers: \{ Range: `bytes=\$\{from\}-\$\{from \+ length - 1\}` \} \}\)/);
    expect(pm).not.toMatch(/method:|body:/);
  });

  it('asks for the precise position in one place, after a click, and never lets it pick a tile', () => {
    const text = (file: string) => sources.find(([f]) => f === file)?.[1] ?? '';
    expect(sources.filter(([, t]) => /geolocation|\.latitude|\.longitude/.test(t)).map(([f]) => f)).toEqual(['src/sections/s02.ts']);
    const s02 = text('src/sections/s02.ts');
    expect(s02.match(/getCurrentPosition/g)).toHaveLength(1);
    expect(s02.indexOf("btn.addEventListener('click'")).toBeLessThan(s02.indexOf('getCurrentPosition'));
    expect(s02.indexOf('getCurrentPosition')).toBeLessThan(s02.indexOf('return {'));
    // In the map, tiles are picked in load() and finer(). Both take no argument, and both read the network circle only.
    const map = text('src/map/index.ts');
    expect(map.match(/\bcover\(/g)).toHaveLength(2);
    for (const call of map.match(/\bcover\([^)]*\)/g) ?? []) expect(call).toMatch(/^cover\(net!?\.lat, net!?\.lon, /);
    const pin = /\n    pin\(lat, lon\) \{([\s\S]*?)\n    \},/.exec(map)?.[1] ?? '';
    expect(pin).toContain('pinAt =');
    expect(pin).not.toMatch(/fetchAll|archive|open\(|cover\(|finer\(/);
    // A press shuts the archive for good: every read after it is refused before it becomes a request.
    expect(map).toMatch(/pressed\(\) \{ frozen = true; \}/);
    expect(map).toMatch(/frozen \? Promise\.reject\(/);
    expect(map).toMatch(/openArchive\(guarded\)/);
    expect(map.match(/frozen = /g)).toHaveLength(2);
    expect(s02.indexOf('real.pressed()')).toBeLessThan(s02.indexOf('getCurrentPosition'));
    expect(s02.indexOf('real.pressed()')).toBeGreaterThan(s02.indexOf("btn.addEventListener('click'"));
    // Nothing in src/map but the archive reader can send, and the reader never sees a position.
    expect(sources.filter(([f, t]) => f.startsWith('src/map/') && /\bfetch\s*\(|sendBeacon/.test(t)).map(([f]) => f)).toEqual(['src/map/pmtiles.ts']);
    expect(text('src/map/pmtiles.ts')).not.toMatch(/\blat\b|\blon\b|pin/);
  });

  it('has no other way to send anything', () => {
    const SENDERS = /XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|\.submit\(|new Image\(|importScripts|serviceWorker/;
    expect(sources.filter(([, text]) => SENDERS.test(text)).map(([file]) => file)).toEqual([]);
  });

  it('keeps what the edge answers away from the share card and out of every URL', () => {
    const share = sources.filter(([file]) => file.startsWith('src/share/'));
    expect(share.length).toBeGreaterThan(1);
    expect(share.filter(([, text]) => /readout|\/live|provider|resolver|route|hops|tcp/i.test(text)).map(([file]) => file)).toEqual([]);
    const WRITES_URL = /history\.(?:pushState|replaceState)|location\.(?:href|hash|search|assign|replace)\s*(?:=[^=]|\()/;
    expect(sources.filter(([, text]) => WRITES_URL.test(text)).map(([file]) => file)).toEqual([]);
  });

  it('keeps nothing in the browser between visits', () => {
    const STORES = /localStorage|sessionStorage|indexedDB|document\.cookie|caches\./;
    expect(sources.filter(([, text]) => STORES.test(text)).map(([file]) => file)).toEqual([]);
  });
});

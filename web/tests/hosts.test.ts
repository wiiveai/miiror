import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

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

  it('makes its requests in 2 places, each to a same-origin path', () => {
    const callers = sources.filter(([, text]) => /\bfetch\s*\(/.test(text)).map(([file]) => file).sort();
    expect(callers).toEqual(['src/readout/fetch.ts', 'src/trackers/load.ts']);
    const src = (name: string) => sources.find(([file]) => file === name)?.[1] ?? '';
    expect(src('src/readout/fetch.ts')).toMatch(/fetch\('\/api\/readout'/);
    // Section 05 reads the tracker snapshot. One call, always under /data/trackers/, with no cookie and no Referer.
    const calls = src('src/trackers/load.ts').match(/\bfetch\s*\([^\n]*/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^fetch\(`\/data\/trackers\/\$\{name\}`, \{ credentials: 'omit', referrerPolicy: 'no-referrer' \}\)/);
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

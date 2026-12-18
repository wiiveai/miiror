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

  it('makes requests in 2 places only, each to a same-origin path: the readout, and the opt-in rarity count', () => {
    const text = (file: string) => sources.find(([f]) => f === file)?.[1] ?? '';
    const callers = sources.filter(([, t]) => /\bfetch\s*\(/.test(t)).map(([file]) => file).sort();
    expect(callers).toEqual(['src/rarity/count.ts', 'src/readout/fetch.ts']);
    expect(text('src/readout/fetch.ts')).toMatch(/fetch\('\/api\/readout'/);
    expect(text('src/rarity/count.ts').match(/\bfetch\s*\(\s*'[^']*'/g)).toEqual(["fetch('/api/rarity'"]);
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

  it('has no other way to send anything', () => {
    const SENDERS = /XMLHttpRequest|sendBeacon|WebSocket|EventSource|RTCPeerConnection|\.submit\(|new Image\(|importScripts|serviceWorker/;
    expect(sources.filter(([, text]) => SENDERS.test(text)).map(([file]) => file)).toEqual([]);
  });

  it('keeps nothing in the browser between visits', () => {
    const STORES = /localStorage|sessionStorage|indexedDB|document\.cookie|caches\./;
    expect(sources.filter(([, text]) => STORES.test(text)).map(([file]) => file)).toEqual([]);
  });
});

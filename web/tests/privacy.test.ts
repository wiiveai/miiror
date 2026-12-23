import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findLeaks, foreignHosts, windows, withBody, type Seen } from '../privacy/leaks';

// The checker behind `pnpm test:privacy` has to find a leak in every shape one can take, or the suite proves nothing.

const req = (url: string, body: string | Buffer | null = null, headers: Record<string, string> = {}): Seen => ({ method: 'POST', url, headers, body: body === null ? null : Buffer.from(body) });

describe('findLeaks', () => {
  const typed = 'canary-7f3a typed by user-A';
  it('finds a string in the body, the URL, a header, URL-encoded, base64 and hex', () => {
    const shapes = [
      req('https://miiror.com/x', typed),
      req(`https://miiror.com/x?q=${encodeURIComponent(typed)}`),
      req('https://miiror.com/x', null, { 'x-note': typed }),
      req('https://miiror.com/x', Buffer.from(typed).toString('base64')),
      req('https://miiror.com/x', Buffer.from(typed).toString('hex')),
      req('https://miiror.com/x', `{"a":["${typed}"]}`),
    ];
    for (const s of shapes) expect(findLeaks([s], [{ name: 't', text: typed }]), JSON.stringify(s)).toHaveLength(1);
  });
  it('finds a stretch of a file in a body', () => {
    const file = Buffer.from(Array.from({ length: 400 }, (_, i) => (i * 7) % 251));
    const part = file.subarray(100, 220);
    const needles = windows(file).map((bytes) => ({ name: 'file', bytes }));
    expect(findLeaks([{ method: 'POST', url: 'https://miiror.com/x', headers: {}, body: part }], needles).length).toBeGreaterThan(0);
    expect(findLeaks([req('https://miiror.com/x', 'nothing here')], needles)).toEqual([]);
  });
  it('is quiet on a request that carries none of it', () => {
    expect(findLeaks([req('https://miiror.com/api/count/visit')], [{ name: 't', text: typed }])).toEqual([]);
  });
});

describe('withBody', () => {
  const x = 'https://miiror.com/x';
  it('flags a body Playwright read, one it could not but that states a length, and one that states none', () => {
    for (const s of [req(x, 'abc'), req(x, null, { 'content-length': '27' }), req(x)]) expect(withBody([s]), JSON.stringify(s)).toHaveLength(1);
  });
  it('is quiet on an empty POST and on a GET', () => {
    expect(withBody([req(x, null, { 'content-length': '0' }), { method: 'GET', url: x, headers: {}, body: null }])).toEqual([]);
  });
});

describe('foreignHosts', () => {
  it('allows miiror.com and its subdomains, data: and blob:, and nothing else', () => {
    const urls = ['https://miiror.com/', 'https://t-us-west1.miiror.com/t', 'https://abc.d.miiror.com/x', 'data:image/png;base64,AA', 'blob:https://miiror.com/1'];
    expect(foreignHosts(urls.map((u) => req(u)))).toEqual([]);
    const bad = ['https://miiror.com.example.net/', 'https://notmiiror.com/', 'https://example.net/', 'wss://example.net/s', 'http://127.0.0.1/'];
    expect(foreignHosts(bad.map((u) => req(u)))).toEqual(bad);
  });
});

describe('.github/workflows/privacy.yml', () => {
  const yml = readFileSync(new URL('../../.github/workflows/privacy.yml', import.meta.url), 'utf8');
  const uses = [...yml.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
  it("uses only GitHub's own actions, each pinned to a commit", () => {
    expect(uses.length).toBeGreaterThanOrEqual(3);
    for (const u of uses) expect(u).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
    expect(yml.replace(/#.*$/gm, '')).not.toMatch(/docker:\/\/|\.\/\.github\/actions|secrets\.|id-token|pull_request_target/);
  });
  it('runs on every pull request, with no path filter, and runs the privacy suite', () => {
    expect(yml).toMatch(/^on:\n  pull_request:\n/m);
    expect(yml.slice(yml.indexOf('pull_request:'), yml.indexOf('push:'))).not.toMatch(/paths/);
    expect(yml).toContain('pnpm --filter @miiror/web test:privacy');
    expect(yml).toContain('corepack enable pnpm');
  });
});

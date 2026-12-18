import { afterEach, describe, expect, it, vi } from 'vitest';
import dnsFixture from '../fixtures/dns.json';
import readoutFixture from '../fixtures/readout.json';
import traceFixture from '../fixtures/trace.json';
import { dnsProvider } from '../src/live';
import { count, fetchResolver, fetchTrace } from '../src/live/api';
import { namesPlaces, routeRows } from '../src/live/route';
import { stackLine } from '../src/live/stack';
import { parseReadout } from '../src/readout/parse';
import type { Readout } from '../src/readout/types.gen';
import { footerLine } from '../src/sections/footer';

const TOKEN = readoutFixture.dns.token;
type Answer = { status: number; body?: unknown } | Error;

/** Answers each fetch in turn and notes what was asked. */
function fakeFetch(...answers: Answer[]) {
  const asked: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal('location', { hostname: 'miiror.com', search: '' });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    asked.push({ url, init });
    const a = answers.shift() ?? new Error('unexpected request');
    if (a instanceof Error) throw a;
    return { status: a.status, ok: a.status >= 200 && a.status < 300, json: async () => a.body };
  });
  return asked;
}
afterEach(() => vi.unstubAllGlobals());

describe('fixtures', () => {
  it('fit the contract', () => {
    expect(parseReadout(traceFixture)).toEqual(traceFixture);
    expect(parseReadout({ v: 1, ms: 1, dns: dnsFixture })?.dns).toEqual(dnsFixture);
  });
});

describe('DNS provider', () => {
  it('asks for the one-time name, then asks the edge who looked it up', async () => {
    const asked = fakeFetch({ status: 204 }, { status: 200, body: dnsFixture });
    expect(await dnsProvider(readoutFixture as Readout)).toBe('Example DNS');
    expect(asked.map((a) => a.url)).toEqual([`https://${TOKEN}.d.miiror.com/x`, `/api/dns/${TOKEN}`]);
    expect(asked[0].init).toMatchObject({ mode: 'no-cors', cache: 'no-store', credentials: 'omit' });
    for (const a of asked) { expect(a.init?.body).toBeUndefined(); expect(a.init?.method).toBeUndefined(); }
  });
  it('still asks the edge when the one-time name fails to load: the lookup happened anyway', async () => {
    const asked = fakeFetch(new Error('tls'), { status: 200, body: dnsFixture });
    expect(await dnsProvider(readoutFixture as Readout)).toBe('Example DNS');
    expect(asked).toHaveLength(2);
  });
  it('gives the one-time name 4 s, then asks the edge anyway', async () => {
    vi.stubGlobal('location', { hostname: 'miiror.com', search: '' });
    const waits: number[] = [], asked: string[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => { waits.push(ms); return real(ms === 4000 ? 5 : ms); });
    // A name that resolves and then never answers: only the signal ends it.
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      asked.push(url);
      if (url.startsWith('https://')) return new Promise((_, no) => init?.signal?.addEventListener('abort', () => no(new Error('timeout'))));
      return Promise.resolve({ status: 200, json: async () => dnsFixture });
    });
    try {
      expect(await dnsProvider(readoutFixture as Readout)).toBe('Example DNS');
      expect(asked).toEqual([`https://${TOKEN}.d.miiror.com/x`, `/api/dns/${TOKEN}`]);
      expect(waits[0]).toBe(4000);
    } finally { vi.restoreAllMocks(); }
  });
  it('makes no request without a token', async () => {
    const asked = fakeFetch();
    expect(await dnsProvider(null)).toBeNull();
    expect(await dnsProvider({ v: 1, ms: 1 })).toBeNull();
    expect(await dnsProvider({ v: 1, ms: 1, dns: { provider: 'Example DNS' } })).toBeNull();
    expect(await dnsProvider({ v: 1, ms: 1, dns: { token: 'example.com/' } })).toBeNull();
    expect(asked).toEqual([]);
  });
  it('retries a 204 3 times, then gives up', async () => {
    const asked = fakeFetch({ status: 204 }, { status: 204 }, { status: 204 }, { status: 200, body: dnsFixture });
    expect((await fetchResolver(TOKEN))?.provider).toBe('Example DNS');
    expect(asked).toHaveLength(4);
    const again = fakeFetch({ status: 204 }, { status: 204 }, { status: 204 }, { status: 204 }, { status: 200, body: dnsFixture });
    expect(await fetchResolver(TOKEN)).toBeNull();
    expect(again).toHaveLength(4);
  });
  it('stops on 404, on any other status and on a network error', async () => {
    for (const answer of [{ status: 404 }, { status: 500 }, { status: 429 }, new Error('offline')] as Answer[]) {
      const asked = fakeFetch(answer, { status: 200, body: dnsFixture });
      expect(await fetchResolver(TOKEN)).toBeNull();
      expect(asked).toHaveLength(1);
    }
  });
  it('has no provider when the edge names none, or sends something that is not a name', async () => {
    for (const body of [{ resolverMasked: '198.51.100.▒▒▒' }, { provider: '' }, { provider: 7 }, { provider: 'x'.repeat(81) }, null, 'Example DNS']) {
      fakeFetch({ status: 204 }, { status: 200, body });
      expect(await dnsProvider(readoutFixture as Readout)).toBeNull();
    }
  });
});

describe('route', () => {
  it('draws one row per hop as sent: skipped numbers stay skipped, and nothing is added', () => {
    expect(routeRows(traceFixture.route as Readout['route'])).toEqual([
      ['1', 'Example Net', 'Dallas'],
      ['2', 'Example Backbone', '1.8 ms away'],
      ['4', '2001:db8:aa:▒:▒:▒:▒:▒', '3.2 ms away'],
      ['6', 'You', ''],
    ]);
  });
  it('leaves the number off "You" when the trace never reached the visitor', () => {
    expect(routeRows({ reached: false, hops: [{ n: 1, addrMasked: '192.0.2.▒▒▒', rttMs: 12 }, { you: true }] })).toEqual([['1', '192.0.2.▒▒▒', '12 ms away'], ['', 'You', '']]);
  });
  it('never shows an address, owner or city on the visitor, and skips a hop with nothing to show', () => {
    const hop = { n: 3, you: true, addrMasked: '203.0.113.▒▒▒', owner: 'Example Corp', city: 'Dallas' } as const;
    expect(routeRows({ hops: [{ n: 1, addrMasked: '192.0.2.▒▒▒' }, { n: 2, rttMs: 1 }, hop] })).toEqual([['1', '192.0.2.▒▒▒', ''], ['3', 'You', '']]);
  });
  it('has nothing to draw with no route or no hops', () => {
    expect(routeRows(null)).toBeNull();
    expect(routeRows({})).toBeNull();
    expect(routeRows({ reached: false, hops: [] })).toBeNull();
    expect(routeRows({ hops: [{ n: 1 }] })).toBeNull();
  });
  it('is hidden when no router answered: "You" alone is not a route', () => {
    expect(routeRows({ reached: false, hops: [{ you: true }] })).toBeNull();
    expect(routeRows({ reached: true, hops: [{ n: 2, rttMs: 3 }, { n: 3, you: true }] })).toBeNull();
  });
  it('never prints "0 ms away"', () => {
    const where = (rttMs: number) => routeRows({ hops: [{ n: 1, addrMasked: '192.0.2.▒▒▒', rttMs }] })?.[0][2];
    expect(where(0.04)).toBe('under 0.1 ms away');
    expect(where(0.05)).toBe('0.1 ms away');
    expect(where(0)).toBe('');
  });
  it('says the dataset is where owners and cities come from, and only when a row shows one', () => {
    expect(namesPlaces(traceFixture.route as Readout['route'])).toBe(true);
    expect(namesPlaces({ hops: [{ n: 1, addrMasked: '192.0.2.▒▒▒', rttMs: 1 }, { n: 2, you: true }] })).toBe(false);
    expect(namesPlaces(null)).toBe(false);
  });
  it('asks once, with no parameter, and hides on 429, 503, a network error or a body off the contract', async () => {
    const ok = fakeFetch({ status: 200, body: traceFixture });
    expect(await fetchTrace()).toEqual(traceFixture.route);
    expect(ok.map((a) => a.url)).toEqual(['/api/trace']);
    expect(ok[0].init?.body).toBeUndefined();
    for (const answer of [{ status: 429 }, { status: 503 }, { status: 502 }, new Error('offline'), { status: 200, body: '<html>' }, { status: 200, body: { v: 1, ms: 1 } }] as Answer[]) {
      const asked = fakeFetch(answer, { status: 200, body: traceFixture });
      expect(await fetchTrace()).toBeNull();
      expect(asked, 'no retry').toHaveLength(1);
    }
  });
});

describe('packet guess', () => {
  it('prints the value as sent, with "a guess" next to it', () => {
    for (const os of ['Windows', 'Linux', 'Android', 'macOS', 'iOS', 'macOS or iOS']) {
      expect(stackLine({ os }, 'macOS')).toBe(`The first packet you sent us looks like ${os}, a guess. We matched its shape against known systems. Your browser says macOS.`);
    }
  });
  it('is hidden with no os or no tcp', () => {
    expect(stackLine({ hops: 6, rttMs: 4 }, 'macOS')).toBeNull();
    expect(stackLine(undefined, 'macOS')).toBeNull();
  });
});

describe('counts', () => {
  it('sends each event once per page load, as a path with no body', () => {
    const sent: unknown[][] = [];
    vi.stubGlobal('navigator', { sendBeacon: (...args: unknown[]) => { sent.push(args); return true; } });
    for (const e of ['visit', 'visit', 'shared', 'section07', 'share', 'share', 'wiive', 'wiive', 'visit'] as const) count(e);
    expect(sent).toEqual([['/api/count/visit'], ['/api/count/shared'], ['/api/count/section07'], ['/api/count/share'], ['/api/count/wiive']]);
  });
});

describe('footer', () => {
  it('keeps the log line with the edge\'s number and says what the daily totals hold', () => {
    expect(footerLine(24)).toBe("Our server logs are deleted within 24 hours. Our server keeps daily totals, like how many visits, with nothing about you in them. Everything else on this page ran in your browser, and it's gone when you close the tab.");
    expect(footerLine(1)).toContain('deleted within 1 hour. ');
    expect(footerLine()).not.toContain('hour');
    expect(footerLine()).toContain('daily totals');
  });
});

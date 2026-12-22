import { afterEach, describe, expect, it, vi } from 'vitest';
import fixture from '../fixtures/readout.json';
import { fetchReadout } from '../src/readout/fetch';
import { parseReadout } from '../src/readout/parse';
import { employer } from '../src/sections/ctx';
import { handshakeLine } from '../src/sections/s01';
import { vpnLine } from '../src/sections/s02';
import { buildSays } from '../src/sections/s03';
import type { Signals } from '../src/signals';

// WII-6824: an absent, partial, malformed or out-of-range readout hides rows. It never throws and never prints nonsense.

const signals: Signals = {
  tz: 'America/Chicago', city: 'Chicago', langs: ['en-US'], os: 'macOS', browser: 'Chrome 131', screen: '1440 × 900 at 2×',
  hdr: false, p3: true, cores: 8, mem: 8, gpu: null, fonts: [], canvas: null, touch: false, gpc: undefined, ref: null,
  benchMs: 12, age: 2, id: '4C72·235A·1172', seed: 1, voices: 0, battery: null, at: {},
};
const base = { v: 1, ms: 1 };
const geo = { city: 'Dallas', country: 'United States', lat: 32.78, lon: -96.8, radiusKm: 20, source: 'fixture location database, 2026-12' };

describe('numbers out of range', () => {
  it('drops a radius that is negative, 0 or wider than the planet', () => {
    for (const radiusKm of [-20, 0, 20_041, 1e308]) expect(parseReadout({ ...base, geo: { ...geo, radiusKm } })?.geo).not.toHaveProperty('radiusKm');
    expect(parseReadout({ ...base, geo })?.geo?.radiusKm).toBe(20);
  });
  it('drops both coordinates when either is off the globe', () => {
    for (const bad of [{ lat: 90.01 }, { lat: -91 }, { lon: 180.5 }, { lon: -181 }, { lat: undefined }]) {
      const out = parseReadout({ ...base, geo: { ...geo, ...bad } })?.geo;
      expect(out).not.toHaveProperty('lat');
      expect(out).not.toHaveProperty('lon');
      expect(out?.city).toBe('Dallas');
    }
    expect(parseReadout({ ...base, geo: { ...geo, lat: 90, lon: -180 } })?.geo).toMatchObject({ lat: 90, lon: -180 });
  });
  it('drops 0 hops, negative hops and more hops than a packet can make', () => {
    for (const hops of [0, -1, 256, 6.5]) expect(parseReadout({ ...base, tcp: { hops, rttMs: 4 } })?.tcp).toEqual({ rttMs: 4 });
    expect(parseReadout({ ...base, tcp: { hops: 1 } })?.tcp).toEqual({ hops: 1 });
  });
  it('drops a round trip or a distance that is 0, negative or impossible', () => {
    for (const n of [0, -4, 1e9]) expect(parseReadout({ ...base, tcp: { rttMs: n, distanceKm: n } })?.tcp).toEqual({});
  });
  it('drops a log lifetime the footer could not print honestly', () => {
    for (const logTtlHours of [0, -24, 1e6, 1.5]) expect(parseReadout({ ...base, logTtlHours })).toEqual(base);
  });
  it('drops a radius, a distance or a round trip so small the page would print it as 0', () => {
    expect(parseReadout({ ...base, geo: { ...geo, radiusKm: .02 } })?.geo).not.toHaveProperty('radiusKm');
    expect(parseReadout({ ...base, tcp: { rttMs: .04, distanceKm: .01 } })?.tcp).toEqual({});
    expect(parseReadout({ ...base, geo: { ...geo, radiusKm: .05 }, tcp: { rttMs: .05, distanceKm: .05 } })).toMatchObject({ geo: { radiusKm: .05 }, tcp: { rttMs: .05, distanceKm: .05 } });
  });
  it('drops numbers that JSON cannot carry but a bug could', () => {
    const out = parseReadout({ ...base, geo: { ...geo, radiusKm: NaN, lat: Infinity }, tcp: { hops: NaN, rttMs: -Infinity } });
    expect(out?.geo).toEqual({ city: 'Dallas', country: 'United States', source: geo.source });
    expect(out?.tcp).toEqual({});
  });
  it("keeps the contract's own limits: a rarity salt that is not 32 hex characters hides the whole block", () => {
    expect(parseReadout({ ...base, rarity: { salt: 'nope', rotatesDays: 7 } })).toEqual(base);
    expect(parseReadout({ ...base, rarity: { salt: 'a'.repeat(32), rotatesDays: 0 } })).toEqual(base);
    expect(parseReadout({ ...base, rarity: { salt: 'a'.repeat(32), rotatesDays: 7 } })?.rarity?.rotatesDays).toBe(7);
  });
});

describe('text that is not a value', () => {
  it('drops strings that are blank, far too long or carry control characters', () => {
    const out = parseReadout({ ...base, network: { owner: 'x'.repeat(201), rdns: '   ', kind: 'company' }, ip: { masked: '203.0.113.\u0000' }, headers: { languages: ['en', '\n', 'y'.repeat(500)] } });
    expect(out).toEqual({ ...base, network: { kind: 'company' }, ip: {}, headers: { languages: ['en'] } });
  });
  it('shows no place with no dataset named for it', () => {
    const { source: _, ...unsourced } = geo;
    expect(parseReadout({ ...base, geo: unsourced })).toEqual(base);
  });
  it('ignores keys that only exist on the prototype chain', () => {
    const body = Object.create({ geo, logTtlHours: 24 }, { v: { value: 1, enumerable: true }, ms: { value: 1, enumerable: true } });
    expect(parseReadout(body)).toEqual(base);
  });
});

describe('a body that is not a readout', () => {
  const junk: unknown[] = [undefined, null, 0, 1, '', 'null', '<!doctype html>', [], [base], true, { v: '1', ms: 1 }, { v: 1, ms: '1' }, { v: 1, ms: NaN }, () => base];
  it('comes back null, and nothing throws', () => {
    for (const body of junk) expect(parseReadout(body)).toBeNull();
  });
  it('never throws on any field swapped for any wrong shape, and what survives still fits the page', () => {
    const wrong: unknown[] = [null, 0, -1, 1e400, NaN, '', 'x', [], [[]], {}, { a: { b: 1 } }, true, '<img src=x onerror=alert(1)>'];
    for (const key of Object.keys(fixture)) {
      for (const w of wrong) {
        const out = parseReadout({ ...fixture, [key]: w });
        const was = (fixture as Record<string, unknown>)[key];
        const partly = parseReadout({ ...fixture, [key]: typeof was === 'object' && was ? Object.fromEntries(Object.keys(was).map((k) => [k, w])) : w });
        for (const r of [out, partly]) {
          if (key === 'v' || key === 'ms') { if (r !== null) expect(r).toMatchObject({ v: 1 }); continue; }
          expect(r).not.toBeNull();
          expect(() => { handshakeLine(r!.tls); vpnLine('Chicago', r); employer(r); buildSays({ signals, readout: r }); }).not.toThrow();
          // vpnLine goes in as text. The reveals go in as HTML, so nothing from the edge may arrive there unescaped.
          expect(vpnLine('Chicago', r)).not.toMatch(/undefined|null|NaN|Infinity|\[object/);
          for (const line of buildSays({ signals, readout: r }).flat()) expect(line).not.toMatch(/undefined|null|NaN|Infinity|\[object|<img/);
        }
      }
    }
  });
});

describe('a partial readout', () => {
  it('keeps each field that fits and hides the rest', () => {
    expect(parseReadout({ ...base, geo: { city: 'Dallas', source: geo.source }, tcp: { rttMs: 4 }, tls: { claimed: 'Chrome 131' } }))
      .toEqual({ ...base, geo: { city: 'Dallas', source: geo.source }, tcp: { rttMs: 4 }, tls: { claimed: 'Chrome 131' } });
    expect(handshakeLine({ claimed: 'Chrome 131' })).toBeNull();
    expect(vpnLine('Chicago', { v: 1, ms: 1, geo: { city: 'Dallas' } })).toContain('Your network says Dallas.');
  });
});

describe('fetchReadout with no usable answer', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (res: Partial<Response> | Error) => vi.stubGlobal('fetch', vi.fn(() => (res instanceof Error ? Promise.reject(res) : Promise.resolve(res))));

  it.each([
    ['the network is down', new TypeError('Failed to fetch')],
    ['the edge is slow', new DOMException('timed out', 'TimeoutError')],
    ['the edge answers 502', { ok: false, status: 502, json: () => Promise.resolve(base) }],
    ['the body is not JSON', { ok: true, json: () => Promise.reject(new SyntaxError('Unexpected token <')) }],
    ['the body is JSON null', { ok: true, json: () => Promise.resolve(null) }],
    ['the body is another version', { ok: true, json: () => Promise.resolve({ v: 2, ms: 1 }) }],
  ])('is null when %s', async (_name, res) => {
    answer(res as Partial<Response> | Error);
    const out = await fetchReadout(50);
    expect(out.readout).toBeNull();
    expect(out.at).toBeGreaterThanOrEqual(0);
  });
  it('sends nothing with the request: no body, no query, no cookie', async () => {
    answer({ ok: true, json: () => Promise.resolve(base) });
    expect((await fetchReadout(50)).readout).toEqual(base);
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/readout');
    expect(init.credentials).toBe('omit');
    expect(init.body).toBeUndefined();
    expect(init.method ?? 'GET').toBe('GET');
    expect(Object.keys(init.headers ?? {})).toEqual(['Accept']);
  });
});

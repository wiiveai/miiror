import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { boundKm, distanceKm, narrow, type Disc } from '../src/timing/narrow';
import { timeOne, timeRegions, type ProbeDeps } from '../src/timing/probe';
import { REGIONS } from '../src/timing/regions';
import { regionCopy } from '../src/timing/step';

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');

/** A fake network: each call to get() takes the next duration in the list, or fails on 'x'. */
function fake(script: Record<string, (number | 'x' | 500)[]>): ProbeDeps & { calls: string[] } {
  let clock = 0;
  const calls: string[] = [], left = Object.fromEntries(Object.entries(script).map(([k, v]) => [k, [...v]]));
  return {
    calls,
    now: () => clock,
    get: async (url) => {
      calls.push(url);
      const step = left[url]?.shift();
      if (step == null || step === 'x') throw new Error('failed');
      if (step === 500) return 500;
      clock += step;
      return 204;
    },
  };
}

describe('timing one region', () => {
  it('makes 3 requests, drops the 1st and keeps the smaller of the other 2', async () => {
    const net = fake({ u: [480, 31, 27] });
    expect(await timeOne('u', net)).toBe(27);
    expect(net.calls).toEqual(['u', 'u', 'u']);
  });

  it('never keeps the 1st, even when it is the fastest', async () => {
    expect(await timeOne('u', fake({ u: [5, 40, 60] }))).toBe(40);
  });

  it('gives up on a region whose 1st request fails, without asking again', async () => {
    const net = fake({ u: ['x', 20, 20] });
    expect(await timeOne('u', net)).toBeNull();
    expect(net.calls).toHaveLength(1);
  });

  it('keeps the one that came back when the 2nd or 3rd fails', async () => {
    expect(await timeOne('u', fake({ u: [300, 'x', 44] }))).toBe(44);
    expect(await timeOne('u', fake({ u: [300, 44, 500] }))).toBe(44);
  });

  it('skips a region where only the 1st came back, or the answer is not a 204', async () => {
    expect(await timeOne('u', fake({ u: [300, 'x', 'x'] }))).toBeNull();
    expect(await timeOne('u', fake({ u: [500, 20, 20] }))).toBeNull();
  });
});

describe('timing every region', () => {
  const mapped = REGIONS.filter((r) => r.mapped);

  it('asks only the mapped regions, each on its own miiror.com name', async () => {
    const net = fake(Object.fromEntries(mapped.map((r) => [`https://t-${r.id}.miiror.com/t`, [200, 30, 30]])));
    const got = await timeRegions('miiror.com', net);
    expect(got.map((t) => t.region.id)).toEqual(mapped.map((r) => r.id));
    expect(new Set(net.calls).size).toBe(mapped.length);
    expect(net.calls).toHaveLength(mapped.length * 3);
  });

  it('leaves out a region that fails, and the count on the page is the number that answered', async () => {
    const script = Object.fromEntries(mapped.map((r) => [`/t/${r.id}`, [200, 30 as number | 'x', 30 as number | 'x']]));
    script['/t/us-west1'] = ['x' as never];
    script['/t/europe-north1'] = [200, 'x', 'x'];
    const got = await timeRegions('localhost', fake(script));
    expect(got).toHaveLength(mapped.length - 2);
    expect(got.map((t) => t.region.id)).not.toContain('us-west1');
    expect(regionCopy(got, { kind: 'same' }, 20)!.msg).toBe(`Your browser just timed ${mapped.length - 2} servers in different regions. The slow ones rule places out.`);
    expect(regionCopy(got, { kind: 'same' }, 20)!.pings).toHaveLength(mapped.length - 2);
  });

  it('shows nothing when no region answers', async () => {
    expect(await timeRegions('localhost', fake({}))).toEqual([]);
    expect(regionCopy([], { kind: 'none' }, 20)).toBeNull();
  });
});

describe('the regions', () => {
  it('are 3 in the US, 2 in Europe, 2 in Asia, 1 in South America and 1 in Australia', () => {
    const count = (p: string) => REGIONS.filter((r) => r.id.startsWith(p)).length;
    expect([count('us-'), count('europe-'), count('asia-'), count('southamerica-'), count('australia-')]).toEqual([3, 2, 2, 1, 1]);
  });

  it('match infra/run.tf, region for region and mapped for mapped', () => {
    const tf = read('../../infra/run.tf');
    const infra = [...tf.matchAll(/^\s*"([a-z]+-[a-z]+[0-9])"\s*=\s*\{\s*mapped\s*=\s*(true|false)\s*\}/gm)].map((m) => `${m[1]} ${m[2]}`);
    expect(infra).toEqual(REGIONS.map((r) => `${r.id} ${r.mapped}`));
  });
});

interface City { city: string; lat: number; lon: number; network: Disc | null; ms: Record<string, number> }
const cities = (JSON.parse(read('../fixtures/timings.json')) as { cities: City[] }).cities;
const samples = (c: City, only = REGIONS) => only.filter((r) => c.ms[r.id] != null).map((r) => ({ lat: r.lat, lon: r.lon, ms: c.ms[r.id] }));
const by = (name: string) => cities.find((c) => c.city === name)!;

describe('narrowing, on timings from 5 known cities', () => {
  it('has 5 cities', () => expect(cities.map((c) => c.city)).toEqual(['Dallas', 'London', 'Tokyo', 'São Paulo', 'Sydney']));

  it('a bound is 100 km for each millisecond of round trip, plus 50 km for the site', () => {
    expect(boundKm(10)).toBe(1050);
    expect(boundKm(1e6)).toBeCloseTo(Math.PI * 6371);
  });

  for (const c of cities) {
    it(`${c.city}: the city is inside every circle the method draws`, () => {
      for (const only of [REGIONS, REGIONS.filter((r) => r.mapped)]) {
        const r = narrow(c.network, samples(c, only));
        expect(r.kind).not.toBe('conflict');
        expect(r.kind).not.toBe('none');
        if (r.kind !== 'narrowed') continue;
        expect(distanceKm(r.lat, r.lon, c.lat, c.lon)).toBeLessThanOrEqual(r.km);
        if (c.network) expect(r.km).toBeLessThan(c.network.km);
      }
    });
  }

  it('Dallas: a 20 km network circle is already tighter than any timing, so it stays', () => {
    expect(narrow(by('Dallas').network, samples(by('Dallas')))).toEqual({ kind: 'same' });
  });

  it('London: a 1,500 km circle shrinks to the 1,100 km Belgium allows', () => {
    const r = narrow(by('London').network, samples(by('London')));
    expect(r).toMatchObject({ kind: 'narrowed' });
    if (r.kind === 'narrowed') { expect(r.km).toBeGreaterThan(1000); expect(r.km).toBeLessThan(1150); }
  });

  it('Tokyo: a 1,000 km circle shrinks to about 590 km', () => {
    const r = narrow(by('Tokyo').network, samples(by('Tokyo')));
    if (r.kind !== 'narrowed') throw new Error(r.kind);
    expect(r.km).toBeGreaterThan(540);
    expect(r.km).toBeLessThan(600);
  });

  it('São Paulo: 2,000 km shrinks to about 640 km with its own region, and not at all without it', () => {
    const all = narrow(by('São Paulo').network, samples(by('São Paulo')));
    if (all.kind !== 'narrowed') throw new Error(all.kind);
    expect(all.km).toBeGreaterThan(540);
    expect(all.km).toBeLessThan(650);
    expect(narrow(by('São Paulo').network, samples(by('São Paulo'), REGIONS.filter((r) => r.mapped)))).toEqual({ kind: 'same' });
  });

  it('Sydney: with no network circle, the overlap of the timing discs is the answer', () => {
    const r = narrow(null, samples(by('Sydney')));
    if (r.kind !== 'narrowed') throw new Error(r.kind);
    expect(r.km).toBeLessThanOrEqual(550);
  });

  it('the overlap of 2 discs is smaller than either', () => {
    // 2 servers 1,000 km apart on the equator, each 6 ms away: 650 km discs that overlap in a lens.
    const r = narrow(null, [{ lat: 0, lon: 0, ms: 6 }, { lat: 0, lon: 8.993, ms: 6 }]);
    if (r.kind !== 'narrowed') throw new Error(r.kind);
    expect(r.km).toBeLessThan(450);
    expect(r.km).toBeGreaterThan(400); // the lens is 831 km tall
    expect(r.lon).toBeCloseTo(4.5, 0);
  });

  it('says so when the timings and the network circle cannot both be true', () => {
    // The address is registered in Singapore, and Belgium answers in 9 ms.
    expect(narrow({ lat: 1.35, lon: 103.8, km: 50 }, samples(by('London')))).toEqual({ kind: 'conflict' });
  });

  it('gives nothing for no timings, or timings that contradict each other', () => {
    expect(narrow({ lat: 0, lon: 0, km: 50 }, [])).toEqual({ kind: 'none' });
    expect(narrow(null, [{ lat: 0, lon: 0, ms: 1 }, { lat: 0, lon: 90, ms: 1 }])).toEqual({ kind: 'none' });
  });
});

describe('the copy', () => {
  const t = (id: string, ms: number) => ({ region: REGIONS.find((r) => r.id === id)!, ms });
  const three = [t('us-central1', 24.4), t('asia-northeast1', 150), t('us-east4', 38)];

  it('lists the slowest first', () => {
    expect(regionCopy(three, { kind: 'same' }, 20)!.pings).toEqual(['Tokyo 150 ms', 'Virginia 38 ms', 'Iowa 24 ms']);
  });

  it('says how wide the overlap is when it beats what the page had', () => {
    expect(regionCopy(three, { kind: 'narrowed', lat: 0, lon: 0, km: 590 }, 1000)!.out).toBe('Where they overlap is a circle about 1,180 km wide.');
    expect(regionCopy(three, { kind: 'narrowed', lat: 0, lon: 0, km: 590 }, null)!.out).toBe('Where they overlap is a circle about 1,180 km wide.');
  });

  it('says the circle stays when the timings rule nothing out', () => {
    const out = "The closest, Iowa, answered in 24 ms. That only says you're within 2,490 km of it, so the circle stays.";
    expect(regionCopy(three, { kind: 'same' }, 20)!.out).toBe(out);
    expect(regionCopy(three, { kind: 'narrowed', lat: 0, lon: 0, km: 590 }, 6)!.out).toBe(out);
  });

  it('says so when the timings do not fit the circle', () => {
    expect(regionCopy(three, { kind: 'conflict' }, 20)!.out).toMatch(/^The timings don't fit that circle\./);
  });

  it('counts 1 server as 1', () => {
    expect(regionCopy([three[0]], { kind: 'same' }, 20)!.msg).toBe('Your browser just timed 1 server in 1 region. The slow ones rule places out.');
  });
});

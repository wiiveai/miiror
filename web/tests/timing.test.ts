import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { boundKm, distanceKm, KM_PER_MS, narrow, SITE_SLACK_KM, type Disc } from '../src/timing/narrow';
import { clockStepMs, timeOne, timeRegions, type ProbeDeps } from '../src/timing/probe';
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
    expect(regionCopy(got, { kind: 'same' }, 20)!.msg).toBe(`Your browser just timed ${mapped.length - 2} servers in different regions. The fast ones rule places out.`);
    expect(regionCopy(got, { kind: 'same' }, 20)!.pings).toHaveLength(mapped.length - 2);
  });

  it('adds the step of the clock to every time before it becomes a distance', async () => {
    // A clock that only moves in steps of 100 ms, as the strictest browser settings give. A 130 ms round trip
    // that starts at 90 on the real clock reads as 200 - 0 or 200 - 100: the reading can be 30 ms short.
    let real = 90;
    const coarse: ProbeDeps = { now: () => Math.floor(real / 100) * 100, get: async () => { real += 130; return 204; } };
    const [got] = await timeRegions('localhost', coarse, [mapped[0]]);
    expect(got.ms).toBe(100);
    expect(got.atMostMs).toBe(200);
    expect(got.atMostMs).toBeGreaterThanOrEqual(130);
  });

  it('keeps a region whose round trip was shorter than 1 step of the clock, and never calls that 0 km', async () => {
    let real = 0;
    const coarse: ProbeDeps = { now: () => Math.floor(real / 100) * 100, get: async () => { real += 40; return 204; } };
    const got = await timeRegions('localhost', coarse, [mapped[0], mapped[1]]);
    expect(got.length).toBeGreaterThan(0);
    for (const t of got) { expect(t.atMostMs).toBeGreaterThanOrEqual(40); expect(t.atMostMs).toBeGreaterThanOrEqual(100); }
    const zero = { region: mapped[0], ms: 0, atMostMs: 100 };
    expect(regionCopy([zero], { kind: 'same' }, 20)!.pings).toEqual([`${mapped[0].name} under 100 ms`]);
  });

  it('reads the step off the clock: the smallest gap between 2 different readings', () => {
    expect(clockStepMs([300, 100, 100, 200, 700])).toBe(100);
    expect(clockStepMs([5, 5.1, 9])).toBeCloseTo(.1);
    expect(clockStepMs([7, 7, 7])).toBe(Infinity);
    expect(clockStepMs([])).toBe(Infinity);
  });

  it('skips every region when the clock never moved, because then no time can be trusted', async () => {
    expect(await timeRegions('localhost', { now: () => 5, get: async () => 204 })).toEqual([]);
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

  it('a bound is 150 km for each millisecond of round trip, plus 50 km for the site', () => {
    expect(boundKm(10)).toBe(1550);
    // Light in a vacuum covers 299.792 km in a millisecond, and the round trip covers the distance twice.
    // The ceiling must not be under that: a satellite or radio link runs at nearly the full speed.
    expect(KM_PER_MS).toBeGreaterThanOrEqual(299.792458 / 2);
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

  it('London: Belgium at 10 ms allows 1,565 km, which is no tighter than a 1,500 km circle, so it stays', () => {
    expect(narrow(by('London').network, samples(by('London')))).toEqual({ kind: 'same' });
  });

  it('Tokyo: a 1,000 km circle shrinks to the 815 km its own region allows', () => {
    const r = narrow(by('Tokyo').network, samples(by('Tokyo')));
    if (r.kind !== 'narrowed') throw new Error(r.kind);
    expect(r.km).toBeCloseTo(5.1 * KM_PER_MS + SITE_SLACK_KM);
  });

  it('São Paulo: 2,000 km shrinks to 845 km with its own region, and not at all without it', () => {
    const all = narrow(by('São Paulo').network, samples(by('São Paulo')));
    if (all.kind !== 'narrowed') throw new Error(all.kind);
    expect(all.km).toBeCloseTo(5.3 * KM_PER_MS + SITE_SLACK_KM);
    expect(narrow(by('São Paulo').network, samples(by('São Paulo'), REGIONS.filter((r) => r.mapped)))).toEqual({ kind: 'same' });
  });

  it('Sydney: with no network circle, the overlap of the timing discs is the answer', () => {
    const r = narrow(null, samples(by('Sydney')));
    if (r.kind !== 'narrowed') throw new Error(r.kind);
    expect(r.km).toBeLessThanOrEqual(800);
  });

  it('a disc that covers the whole world narrows nothing', () => {
    expect(narrow(null, [{ lat: 0, lon: 0, ms: 400 }])).toEqual({ kind: 'same' });
  });

  it('never draws a circle wider than the smallest disc', () => {
    for (const c of cities) {
      const s = samples(c), r = narrow(c.network, s);
      if (r.kind === 'narrowed') expect(r.km).toBeLessThanOrEqual(Math.min(...s.map((x) => boundKm(x.ms))) + 1e-6);
    }
  });

  it('the overlap of 2 discs is smaller than either', () => {
    // 2 servers 1,000 km apart on the equator, each 4 ms away: 650 km discs that overlap in a lens.
    const r = narrow(null, [{ lat: 0, lon: 0, ms: 4 }, { lat: 0, lon: 8.993, ms: 4 }]);
    if (r.kind !== 'narrowed') throw new Error(r.kind);
    expect(r.km).toBeLessThan(450);
    expect(r.km).toBeGreaterThan(415); // the lens is 831 km tall, so no circle under 415 km holds it
    expect(r.lon).toBeCloseTo(4.5, 0);
  });

  it('says so when the timings and the network circle cannot both be true', () => {
    // The address is registered in Singapore, and Belgium answers in 10 ms.
    expect(narrow({ lat: 1.35, lon: 103.8, km: 50 }, samples(by('London')))).toEqual({ kind: 'conflict' });
  });

  it('gives nothing for no timings, or timings that contradict each other', () => {
    expect(narrow({ lat: 0, lon: 0, km: 50 }, [])).toEqual({ kind: 'none' });
    expect(narrow(null, [{ lat: 0, lon: 0, ms: 1 }, { lat: 0, lon: 90, ms: 1 }])).toEqual({ kind: 'none' });
  });
});

/**
 * The claim the page makes is that you're inside the circle. These cases try to break it: places all over the
 * world, the poles included, with every signal running at the full speed of light or within 5% of it, so the
 * discs overlap in the thinnest slivers they can.
 */
describe('narrowing never leaves the true place outside the circle', () => {
  let seed = 20261218;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const deg = 180 / Math.PI;

  function trial(lat: number, lon: number, stretch: number) {
    const R = 20 + rnd() * rnd() * 4000;
    const centre = { lat: Math.max(-89.9, Math.min(89.9, lat + (rnd() - .5) * R / 111)), lon: lon + (rnd() - .5) * R / 111 };
    const network = rnd() < .25 || distanceKm(lat, lon, centre.lat, centre.lon) > R ? null : { ...centre, km: R };
    const asked = REGIONS.filter(() => rnd() < .8);
    // The fastest any signal can do: the straight line to the town, at the speed of light, there and back.
    const s = asked.map((r) => ({ lat: r.lat, lon: r.lon, ms: Math.max(.001, distanceKm(lat, lon, r.lat, r.lon) / (299.792458 / 2) * (1 + rnd() * stretch)) }));
    if (!s.length) return;
    const r = narrow(network, s);
    const at = `${lat},${lon} ${JSON.stringify(network)} ${JSON.stringify(s)}`;
    expect(r.kind, at).not.toBe('conflict');
    expect(r.kind, at).not.toBe('none');
    if (r.kind === 'narrowed') {
      expect(distanceKm(r.lat, r.lon, lat, lon), at).toBeLessThanOrEqual(r.km + 1e-6);
      if (network) expect(r.km, at).toBeLessThan(network.km);
    }
  }

  it('anywhere on the globe', () => {
    for (let i = 0; i < 700; i++) trial(Math.asin(rnd() * 2 - 1) * deg, rnd() * 360 - 180, .05);
  }, 60_000);

  it('near the poles, where east and north run out', () => {
    for (let i = 0; i < 300; i++) trial((rnd() < .5 ? 1 : -1) * (75 + rnd() * 14.9), rnd() * 360 - 180, .05);
  }, 60_000);

  it('next to a server, where the discs are smallest', () => {
    for (let i = 0; i < 300; i++) { const r = REGIONS[Math.floor(rnd() * REGIONS.length)]; trial(r.lat + (rnd() - .5) * 2, r.lon + (rnd() - .5) * 2, .5); }
  }, 60_000);

  it('in a sliver between 2 discs that a coarse grid would miss', () => {
    // 2 servers 1,000 km apart. The visitor stands on the line between them and both signals run flat out,
    // so the 2 discs overlap in a lens 100 km thick and 458 km long. A place near its tip is still in it.
    const a = { lat: 0, lon: 0 }, b = { lat: 0, lon: 8.993 };
    const ms = (500 + 50 - SITE_SLACK_KM) / KM_PER_MS;
    for (const lat of [0, 1, 1.8, 2, 2.05, -2.05]) {
      const here = { lat, lon: 4.4965 };
      if (distanceKm(here.lat, here.lon, a.lat, a.lon) > boundKm(ms)) throw new Error('the case is wrong');
      for (const network of [null, { lat: 0, lon: 4.4965, km: 3000 }, { lat: 20, lon: 4.4965, km: 2600 }]) {
        const r = narrow(network, [{ ...a, ms }, { ...b, ms }]);
        if (r.kind !== 'narrowed') throw new Error(r.kind);
        expect(distanceKm(r.lat, r.lon, here.lat, here.lon)).toBeLessThanOrEqual(r.km);
      }
    }
  });
});

describe('the copy', () => {
  const t = (id: string, ms: number) => ({ region: REGIONS.find((r) => r.id === id)!, ms, atMostMs: ms + .1 });
  const three = [t('us-central1', 24.4), t('asia-northeast1', 150), t('us-east4', 38)];

  it('lists the slowest first', () => {
    expect(regionCopy(three, { kind: 'same' }, 20)!.pings).toEqual(['Tokyo 150 ms', 'Virginia 38 ms', 'Iowa 24 ms']);
  });

  it('says how wide the overlap is when it beats what the page had', () => {
    expect(regionCopy(three, { kind: 'narrowed', lat: 0, lon: 0, km: 590 }, 1000)!.out).toBe('Where they overlap is a circle about 1,180 km wide.');
    expect(regionCopy(three, { kind: 'narrowed', lat: 0, lon: 0, km: 590 }, null)!.out).toBe('Where they overlap is a circle about 1,180 km wide.');
  });

  it('says the circle stays when the timings rule nothing out', () => {
    const out = "The closest, Iowa, answered in 24 ms. That only says you're within 3,725 km of it, so the circle stays.";
    expect(regionCopy(three, { kind: 'same' }, 20)!.out).toBe(out);
    expect(regionCopy(three, { kind: 'narrowed', lat: 0, lon: 0, km: 590 }, 6)!.out).toBe(out);
  });

  it('does not speak of a circle staying when there was none', () => {
    expect(regionCopy(three, { kind: 'same' }, null)!.out).toBe("The closest, Iowa, answered in 24 ms. That only says you're within 3,725 km of it, which rules nothing out.");
  });

  it('says so when the timings do not fit the circle', () => {
    expect(regionCopy(three, { kind: 'conflict' }, 20)!.out).toMatch(/^The timings don't fit that circle\./);
  });

  it('counts 1 server as 1', () => {
    expect(regionCopy([three[0]], { kind: 'same' }, 20)!.msg).toBe('Your browser just timed 1 server in 1 region. The fast ones rule places out.');
  });
});

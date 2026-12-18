// Records one entry for fixtures/timings.json from the machine it runs on, with the same code the page uses.
// Run it somewhere you know the position of, once the timing servers are up:
//
//   node scripts/record-timings.ts "Dallas" 32.78 -96.80 >> /tmp/entry.json
//
// It asks every region, mapped or not, so a region with no miiror.com name yet is just left out.
import { timeOne } from '../src/timing/probe.ts';
import { REGIONS, timingUrl } from '../src/timing/regions.ts';

const [city, lat, lon] = process.argv.slice(2);
if (!city || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) {
  console.error('usage: node scripts/record-timings.ts <city> <lat> <lon>');
  process.exit(2);
}
const deps = {
  get: async (url: string) => (await fetch(url, { signal: AbortSignal.timeout(4000) })).status,
  now: () => performance.now(),
};
const ms: Record<string, number> = {};
for (const region of REGIONS) {
  const t = await timeOne(timingUrl(region, 'miiror.com'), deps);
  if (t != null) ms[region.id] = Math.round(t * 10) / 10;
}
console.log(JSON.stringify({ city, lat: Number(lat), lon: Number(lon), recorded: new Date().toISOString().slice(0, 10), ms }, null, 2));

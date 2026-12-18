/**
 * Turns round-trip times into a circle.
 *
 * Nothing carries a signal faster than light in a vacuum: 299,792 km a second, just under 300 km in a millisecond.
 * A round trip of t ms is there and back, so the server is at most t x 150 km away, however the route bends.
 * That's a ceiling, not a guess: glass fibre is a third slower, and queues and detours only add time, so the real
 * distance is less, often much less. The ceiling is not set at the speed of fibre (about 100 km for each ms)
 * because not every link is fibre. A radio or satellite hop runs at nearly the full speed, and a ceiling that a
 * real signal can beat would draw a circle with the visitor outside it.
 * Each region that answers gives one such disc. The visitor is inside all of them, and inside the
 * network circle. This file finds the smallest circle around that overlap.
 */

export interface Disc { lat: number; lon: number; km: number }
/** ms is the longest the round trip can have taken: the time measured plus what the clock can't resolve. */
export interface Sample { lat: number; lon: number; ms: number; name?: string }

export type Narrowed =
  /** The overlap is smaller than what we had. */
  | { kind: 'narrowed'; lat: number; lon: number; km: number }
  /** Every point of the network circle fits the timings: they rule nothing out. */
  | { kind: 'same' }
  /** No point of the network circle fits the timings. */
  | { kind: 'conflict' }
  /** Nothing to work with, or timings that contradict each other. */
  | { kind: 'none' };

/** Half of 299.792 km, rounded up: the round trip covers the distance twice. */
export const KM_PER_MS = 150;
/** A region's coordinates are its town. The building can be this far off. */
export const SITE_SLACK_KM = 50;
const EARTH_KM = 6371, HALF_WAY_KM = Math.PI * EARTH_KM;
const RINGS = 64, SPOKES = 128;
/**
 * No point of a filled disc of radius km is farther than this from a grid point: half a ring step out or in
 * to the nearest ring, then at most half the gap between 2 spokes along it.
 */
const gridReachKm = (km: number): number => km / (2 * RINGS) + Math.PI * km / SPOKES;
const rad = Math.PI / 180;

type Vec = [number, number, number];
const vec = (lat: number, lon: number): Vec => [Math.cos(lat * rad) * Math.cos(lon * rad), Math.cos(lat * rad) * Math.sin(lon * rad), Math.sin(lat * rad)];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec): Vec => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
const arcKm = (a: Vec, b: Vec) => Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * EARTH_KM;

/** Great-circle distance in km. */
export const distanceKm = (aLat: number, aLon: number, bLat: number, bLon: number): number => arcKm(vec(aLat, aLon), vec(bLat, bLon));

/** The farthest the server can be for a round trip of ms. Past half way round, it says nothing. */
export const boundKm = (ms: number): number => Math.min(ms * KM_PER_MS + SITE_SLACK_KM, HALF_WAY_KM);

/** Points spread over a disc: the centre, then RINGS rings of SPOKES points out to the edge. */
function fill(d: Disc): Vec[] {
  const c = vec(d.lat, d.lon);
  // Two directions at right angles to the centre, to walk away from it along.
  // Near a pole the usual "east" has no length to speak of, so start from another axis there. Either way it is
  // made square to the centre: a skewed pair would bend the grid and leave gaps wider than gridReachKm allows.
  const k: Vec = Math.abs(c[2]) > .9 ? [1, 0, 0] : [0, 0, 1];
  const east = unit([k[1] * c[2] - k[2] * c[1], k[2] * c[0] - k[0] * c[2], k[0] * c[1] - k[1] * c[0]]);
  const north: Vec = [c[1] * east[2] - c[2] * east[1], c[2] * east[0] - c[0] * east[2], c[0] * east[1] - c[1] * east[0]];
  const out: Vec[] = [c];
  for (let i = 1; i <= RINGS; i++) {
    const a = (d.km * i / RINGS) / EARTH_KM, ca = Math.cos(a), sa = Math.sin(a);
    for (let j = 0; j < SPOKES; j++) {
      const b = 2 * Math.PI * (j + (i % 2) / 2) / SPOKES, cb = Math.cos(b), sb = Math.sin(b);
      out.push([ca * c[0] + sa * (cb * east[0] + sb * north[0]), ca * c[1] + sa * (cb * east[1] + sb * north[1]), ca * c[2] + sa * (cb * east[2] + sb * north[2])]);
    }
  }
  return out;
}

/** A small circle around the points: start in the middle and keep stepping towards whichever point is farthest. */
function enclose(points: Vec[]): { c: Vec; km: number } {
  let c = unit(points.reduce<Vec>((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]], [0, 0, 0]));
  if (!dot(c, c)) c = points[0];
  const farthest = () => points.reduce((far, p) => (dot(p, c) < dot(far, c) ? p : far), points[0]);
  for (let i = 1; i <= 200; i++) {
    const p = farthest();
    c = unit([c[0] + (p[0] - c[0]) / (i + 1), c[1] + (p[1] - c[1]) / (i + 1), c[2] + (p[2] - c[2]) / (i + 1)]);
  }
  return { c, km: arcKm(c, farthest()) };
}

/**
 * network is the circle from the location database, or null when the edge sent none.
 * With no network circle the answer is the overlap of the timing discs alone.
 */
export function narrow(network: Disc | null, samples: Sample[]): Narrowed {
  const timed = samples.filter((s) => s.ms > 0).map((s) => ({ c: vec(s.lat, s.lon), km: boundKm(s.ms), lat: s.lat, lon: s.lon }));
  if (!timed.length) return { kind: 'none' };
  const discs = network ? [{ c: vec(network.lat, network.lon), ...network }, ...timed] : timed;
  // The overlap sits inside every disc, so filling the smallest one misses none of it.
  const base = discs.reduce((a, b) => (b.km < a.km ? b : a));
  const whole = (): Narrowed => {
    if (network && base.km >= network.km) return { kind: 'same' };
    // A disc that reaches half way round the world is the whole world. It narrows nothing.
    return base.km >= HALF_WAY_KM ? { kind: 'same' } : { kind: 'narrowed', lat: base.lat, lon: base.lon, km: base.km };
  };
  const points = fill(base);
  // The points are a grid, and the overlap can be a sliver that slips between them. So a grid point is kept when
  // it is within reach of the overlap, not only when it is in it: every place in the overlap then has a kept
  // point within reach, and the circle around the kept points, widened by reach, holds all of the overlap.
  // Testing the points themselves would cut the tips off a thin overlap and could leave the visitor outside.
  const reach = gridReachKm(base.km);
  const fit = points.filter((p) => discs.every((d) => arcKm(p, d.c) <= d.km + reach));
  if (!fit.length) return network ? { kind: 'conflict' } : { kind: 'none' };
  if (fit.length === points.length) return whole();
  const { c, km } = enclose(fit);
  const padded = km + reach;
  // The smallest disc holds the overlap too. When the circle around the grid is no tighter, that disc is the answer.
  if (padded >= base.km) return whole();
  return { kind: 'narrowed', lat: Math.asin(c[2]) / rad, lon: Math.atan2(c[1], c[0]) / rad, km: padded };
}

import type { Readout } from './types.gen';

/**
 * The contract says what type each field is. This says what the page can honestly print.
 * A number outside what's physically possible, or a string too long to be a name, is deleted,
 * so its row stays hidden instead of showing "-40 km wide" or "0 hops".
 * Nothing is clamped or trimmed: a changed value would be a guess with no label.
 */

/** Half the Earth's circumference. No two points are further apart, and no radius is wider. */
const MAX_KM = 20_040;
/** The longest any name, address or signature on the page needs. The longest real one is the HTTP/2 fingerprint. */
const MAX_TEXT = 200;
const MAX_LIST = 32;
/** The page prints distances and times to 1 decimal place. Anything smaller would print as "0 km" or "0 ms". */
const MIN_SHOWN = .05;

type Bag = Record<string, unknown>;
const isBag = (v: unknown): v is Bag => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Deletes `bag[key]` unless it's a number in range. `min` is allowed only when `open` is false. */
function range(bag: unknown, key: string, min: number, max: number, open = false): void {
  if (!isBag(bag) || !(key in bag)) return;
  const v = bag[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v > max || (open ? v <= min : v < min)) delete bag[key];
}

/** Drops strings that are blank, too long, or carry control characters, at any depth. */
function text(node: unknown): void {
  if (Array.isArray(node)) {
    node.length = Math.min(node.length, MAX_LIST);
    for (let i = node.length - 1; i >= 0; i--) {
      if (typeof node[i] === 'string' && !fits(node[i])) node.splice(i, 1); else text(node[i]);
    }
    return;
  }
  if (!isBag(node)) return;
  for (const [key, v] of Object.entries(node)) {
    if (typeof v === 'string' && !fits(v)) delete node[key]; else text(v);
  }
}
const fits = (s: string): boolean => s.trim() !== '' && s.length <= MAX_TEXT && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(s);

/** Takes a readout that already fits the contract and removes what the page must not print. */
export function sane(readout: Readout): Readout {
  const r = readout as unknown as Bag;
  text(r);

  const geo = r.geo;
  range(geo, 'lat', -90, 90);
  range(geo, 'lon', -180, 180);
  range(geo, 'radiusKm', MIN_SHOWN, MAX_KM);
  if (isBag(geo)) {
    // Half a coordinate is no position.
    if (!('lat' in geo) || !('lon' in geo)) { delete geo.lat; delete geo.lon; }
    // A place with no dataset named next to it can't be shown.
    if (!('source' in geo)) delete r.geo;
  }

  const tcp = r.tcp;
  // 0 hops would mean the visitor is the edge. It's a TTL the guess got wrong, so there's nothing to show.
  range(tcp, 'hops', 1, 255);
  range(tcp, 'rttMs', MIN_SHOWN, 60_000);
  range(tcp, 'distanceKm', MIN_SHOWN, MAX_KM);

  range(r.network, 'asn', 1, 4_294_967_295);
  range(r, 'logTtlHours', 1, 8760);
  range(r.rarity, 'rotatesDays', 1, 3650);
  if (isBag(r.rarity) && !('rotatesDays' in r.rarity)) delete r.rarity;

  if (isBag(r.route) && Array.isArray(r.route.hops)) {
    for (const hop of r.route.hops) { range(hop, 'n', 1, 255); range(hop, 'rttMs', 0, 60_000); }
  }
  return readout;
}

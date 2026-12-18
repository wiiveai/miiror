import { gzipSync } from 'node:zlib';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { mercX, mercY } from '../src/map/geo.ts';
import { tileId } from '../src/map/pmtiles.ts';

/**
 * A made-up PMTiles v3 archive for dev, preview and the tests: a street grid and a river around the fixture
 * readout's city, zooms 0 to 13. No real map data is in the repo. The real archive is cut from the Protomaps
 * basemap (see web/README.md, "The map").
 */

const varint = (n: number): number[] => { const out: number[] = []; while (n > 127) { out.push((n % 128) | 128); n = Math.floor(n / 128); } out.push(n); return out; };
const zz = (n: number): number => (n < 0 ? -2 * n - 1 : 2 * n);
const bytes = (field: number, body: number[]): number[] => [...varint(field * 8 + 2), ...varint(body.length), ...body];
const num = (field: number, n: number): number[] => [...varint(field * 8), ...varint(n)];
const str = (field: number, s: string): number[] => bytes(field, [...Buffer.from(s)]);

const KINDS = ['highway', 'major_road', 'minor_road', 'path'];
/** A feature whose points are tile units, 0 to 4096. A polygon closes itself. */
function feature(type: 2 | 3, kind: number | null, pts: [number, number][]): number[] {
  const g = [9, zz(pts[0][0]), zz(pts[0][1]), (pts.length - 1) * 8 + 2];
  for (let i = 1; i < pts.length; i++) g.push(zz(pts[i][0] - pts[i - 1][0]), zz(pts[i][1] - pts[i - 1][1]));
  if (type === 3) g.push(15);
  return bytes(2, [...(kind == null ? [] : bytes(2, [0, kind])), ...num(3, type), ...bytes(4, g.flatMap(varint))]);
}
const layer = (name: string, features: number[][]): number[] =>
  bytes(3, [...num(15, 2), ...str(1, name), ...features.flat(), ...str(3, 'kind'), ...KINDS.flatMap((k) => bytes(4, str(1, k))), ...num(5, 4096)]);

/** Grid lines sit at fixed places in the world, so they line up from one zoom to the next. Level k has a line every 2^-k of the world. */
const LEVELS = [11, 13, 15];
const E = 4096, PAD = 64;

/** One tile: highways, main roads and small roads on a grid, a footpath the page must skip, and a river band every 2^-10 of the world. */
export function fixtureTile(z: number, x: number, y: number): Uint8Array {
  const roads: number[][] = [], water: number[][] = [];
  LEVELS.forEach((k, kind) => {
    if (k - z > 4) return;
    const per = 2 ** (k - z);
    for (let m = Math.ceil(x * per); m < (x + 1) * per; m++) { const u = Math.round((m / per - x) * E); roads.push(feature(2, kind, [[u, -PAD], [u, E / 2], [u, E + PAD]])); }
    for (let m = Math.ceil(y * per); m < (y + 1) * per; m++) { const v = Math.round((m / per - y) * E); roads.push(feature(2, kind, [[-PAD, v], [E + PAD, v]])); }
  });
  roads.push(feature(2, 3, [[0, 0], [E, E]]));
  if (z >= 6) {
    const per = 2 ** (10 - z);
    for (let m = Math.floor(y * per) - 1; m < (y + 1) * per; m++) {
      const top = Math.max(-PAD, Math.round(((m + .4) / per - y) * E)), bottom = Math.min(E + PAD, Math.round(((m + .46) / per - y) * E));
      if (bottom > top && bottom > 0 && top < E) water.push(feature(3, null, [[-PAD, top], [E + PAD, top], [E + PAD, bottom], [-PAD, bottom]]));
    }
  }
  return Uint8Array.from([...layer('places', [feature(2, 0, [[0, 0], [1, 1]])]), ...layer('roads', roads), ...layer('water', water)]);
}

export interface Built { z: number; x: number; y: number; bytes: Uint8Array }

function directory(entries: { id: number; run: number; length: number; offset: number }[]): Buffer {
  const out = varint(entries.length);
  entries.forEach((e, i) => out.push(...varint(e.id - (i ? entries[i - 1].id : 0))));
  for (const e of entries) out.push(...varint(e.run));
  for (const e of entries) out.push(...varint(e.length));
  entries.forEach((e, i) => out.push(...varint(i && e.offset === entries[i - 1].offset + entries[i - 1].length ? 0 : e.offset + 1)));
  return gzipSync(Buffer.from(out));
}

/** Writes the archive. `leafSize` splits the directory into leaves of that many tiles, the way a planet-sized archive is laid out. */
export function buildArchive(tiles: Built[], leafSize = 0): Buffer {
  const sorted = tiles.map((t) => ({ id: tileId(t.z, t.x, t.y), data: gzipSync(t.bytes) })).sort((a, b) => a.id - b.id);
  let at = 0;
  const entries = sorted.map((t) => { const e = { id: t.id, run: 1, length: t.data.length, offset: at }; at += t.data.length; return e; });
  const leaves: Buffer[] = [];
  let rootEntries = entries;
  if (leafSize > 0) {
    rootEntries = []; let leafAt = 0;
    for (let i = 0; i < entries.length; i += leafSize) {
      const leaf = directory(entries.slice(i, i + leafSize));
      rootEntries.push({ id: entries[i].id, run: 0, length: leaf.length, offset: leafAt });
      leaves.push(leaf); leafAt += leaf.length;
    }
  }
  const root = directory(rootEntries), meta = gzipSync(Buffer.from(JSON.stringify({ name: 'miiror fixture', description: 'made-up streets' })));
  if (127 + root.length > 16384) throw new Error('fixture map: the root directory must fit in the first 16 KB');
  const leafBytes = Buffer.concat(leaves), data = Buffer.concat(sorted.map((t) => t.data));
  const head = Buffer.alloc(127);
  head.write('PMTiles'); head[7] = 3;
  const u64 = (pos: number, v: number) => head.writeBigUInt64LE(BigInt(v), pos);
  u64(8, 127); u64(16, root.length);
  u64(24, 127 + root.length); u64(32, meta.length);
  u64(40, 127 + root.length + meta.length); u64(48, leafBytes.length);
  u64(56, 127 + root.length + meta.length + leafBytes.length); u64(64, data.length);
  u64(72, sorted.length); u64(80, sorted.length); u64(88, sorted.length);
  head[96] = 1; head[97] = 2; head[98] = 2; head[99] = 1;
  head[100] = Math.min(...tiles.map((t) => t.z)); head[101] = Math.max(...tiles.map((t) => t.z));
  head.writeInt32LE(-180e7, 102); head.writeInt32LE(-85e7, 106); head.writeInt32LE(180e7, 110); head.writeInt32LE(85e7, 114);
  return Buffer.concat([head, root, meta, leafBytes, data]);
}

/** Every tile from zoom 0 to 13 that touches a box about 130 km wide around the fixture readout's city. `box` widens it, in degrees each way, for a test with a wider circle. */
export function fixtureArchive(lat = 32.78, lon = -96.8, leafSize = 0, box = { lat: .6, lon: .7, zMax: 13 }): Buffer {
  const tiles: Built[] = [];
  for (let z = 0; z <= box.zMax; z++) {
    const n = 2 ** z;
    const x0 = Math.floor(mercX(lon - box.lon) * n), x1 = Math.floor(mercX(lon + box.lon) * n), y0 = Math.floor(mercY(lat + box.lat) * n), y1 = Math.floor(mercY(lat - box.lat) * n);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tiles.push({ z, x, y, bytes: fixtureTile(z, x, y) });
  }
  return buildArchive(tiles, leafSize);
}

/** Dev and preview answer /data/map/streets.pmtiles the way the edge does: the bytes a Range header asks for, as a 206. */
export function fixtureMap(): Plugin {
  let archive: Buffer | null = null;
  const serve = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    if ((req.url ?? '').split('?')[0] !== '/data/map/streets.pmtiles') return next();
    archive ??= fixtureArchive();
    const m = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range ?? ''));
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Accept-Ranges', 'bytes');
    if (!m) { res.end(archive); return; }
    const from = Number(m[1]), to = Math.min(Number(m[2]), archive.length - 1);
    if (from > to) { res.statusCode = 416; res.setHeader('Content-Range', `bytes */${archive.length}`); res.end(); return; }
    res.statusCode = 206;
    res.setHeader('Content-Range', `bytes ${from}-${to}/${archive.length}`);
    res.end(archive.subarray(from, to + 1));
  };
  return {
    name: 'miiror-fixture-map',
    configureServer(server) { server.middlewares.use(serve); },
    configurePreviewServer(server) { server.middlewares.use(serve); },
  };
}

/**
 * Reads tiles out of one PMTiles v3 archive on this origin with HTTP range requests.
 * No library: the format is a 127 byte header, gzipped directories of varints, and the tiles.
 * A request names bytes of the archive and nothing else: no cookie, no Referer, no query.
 */

export const MAP_URL = '/data/map/streets.pmtiles';

export type ReadRange = (from: number, length: number) => Promise<Uint8Array>;

/** Nothing the page needs is larger. A damaged archive can't make the page download more. */
const MAX_DIR = 4 << 20, MAX_TILE = 4 << 20, FIRST = 16384;

export const readRange: ReadRange = async (from, length) => {
  const res = await fetch(MAP_URL, { credentials: 'omit', referrerPolicy: 'no-referrer', headers: { Range: `bytes=${from}-${from + length - 1}` } });
  // A 200 would be the whole archive. Drop it unread.
  if (res.status !== 206) { void res.body?.cancel(); throw new Error(`map: ${res.status}`); }
  return new Uint8Array(await res.arrayBuffer());
};

export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Tile IDs run along a Hilbert curve, one zoom after another. */
export function tileId(z: number, x: number, y: number): number {
  let id = (4 ** z - 1) / 3, a = x, b = y;
  for (let s = 2 ** z / 2; s >= 1; s /= 2) {
    const rx = (a & s) > 0 ? 1 : 0, ry = (b & s) > 0 ? 1 : 0;
    id += s * s * ((3 * rx) ^ ry);
    if (ry === 0) { if (rx === 1) { a = s - 1 - a; b = s - 1 - b; } [a, b] = [b, a]; }
  }
  return id;
}

interface Entry { id: number; run: number; length: number; offset: number }

export function parseDirectory(b: Uint8Array): Entry[] {
  let p = 0;
  const varint = (): number => {
    let v = 0, mul = 1;
    for (;;) {
      if (p >= b.length) throw new Error('map: directory cut short');
      const byte = b[p++]; v += (byte & 127) * mul; mul *= 128;
      if (byte < 128) return v;
    }
  };
  const n = varint(), out: Entry[] = [];
  if (n > b.length) throw new Error('map: directory count');
  let id = 0;
  for (let i = 0; i < n; i++) { id += varint(); out.push({ id, run: 0, length: 0, offset: 0 }); }
  for (const e of out) e.run = varint();
  for (const e of out) e.length = varint();
  out.forEach((e, i) => { const v = varint(); e.offset = v === 0 && i > 0 ? out[i - 1].offset + out[i - 1].length : v - 1; });
  return out;
}

function find(dir: Entry[], id: number): Entry | null {
  let lo = 0, hi = dir.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (dir[mid].id <= id) lo = mid + 1; else hi = mid - 1; }
  const e = dir[hi];
  if (!e) return null;
  return e.run === 0 || id < e.id + e.run ? e : null;
}

export interface Archive {
  minZoom: number;
  maxZoom: number;
  /** The tile's bytes, unzipped, or null when the archive has no such tile. */
  tile(z: number, x: number, y: number): Promise<Uint8Array | null>;
}

const NONE = 1, GZIP = 2;

/** Reads the header and the root directory in one request, then answers tile lookups. */
export async function openArchive(read: ReadRange = readRange): Promise<Archive> {
  const head = await read(0, FIRST);
  if (head.length < 127 || String.fromCharCode(...head.subarray(0, 7)) !== 'PMTiles' || head[7] !== 3) throw new Error('map: not a PMTiles v3 archive');
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const u64 = (at: number): number => Number(view.getBigUint64(at, true));
  const rootAt = u64(8), rootLen = u64(16), leavesAt = u64(40), dataAt = u64(56);
  const dirZip = head[97], tileZip = head[98], tileType = head[99];
  if (tileType !== 1) throw new Error('map: not vector tiles');
  for (const c of [dirZip, tileZip]) if (c !== NONE && c !== GZIP) throw new Error('map: compression the page does not read');
  if (rootLen > MAX_DIR) throw new Error('map: root directory too large');
  const unzip = (bytes: Uint8Array, how: number) => (how === GZIP ? gunzip(bytes) : Promise.resolve(bytes));
  const rootBytes = rootAt + rootLen <= head.length ? head.subarray(rootAt, rootAt + rootLen) : await read(rootAt, rootLen);
  const root = parseDirectory(await unzip(rootBytes, dirZip));
  const leaves = new Map<number, Promise<Entry[]>>();
  const leaf = (e: Entry): Promise<Entry[]> => {
    let dir = leaves.get(e.offset);
    if (!dir) {
      if (e.length > MAX_DIR) throw new Error('map: leaf directory too large');
      dir = read(leavesAt + e.offset, e.length).then((b) => unzip(b, dirZip)).then(parseDirectory);
      leaves.set(e.offset, dir);
    }
    return dir;
  };
  return {
    minZoom: head[100], maxZoom: head[101],
    async tile(z, x, y) {
      const n = 2 ** z, id = tileId(z, ((x % n) + n) % n, y);
      let dir = root;
      for (let depth = 0; depth < 4; depth++) {
        const e = find(dir, id);
        if (!e) return null;
        if (e.run > 0) {
          if (e.length > MAX_TILE) throw new Error('map: tile too large');
          return unzip(await read(dataAt + e.offset, e.length), tileZip);
        }
        dir = await leaf(e);
      }
      return null;
    },
  };
}

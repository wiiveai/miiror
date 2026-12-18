/**
 * Reads the 2 layers the map draws out of a Mapbox Vector Tile: roads and water.
 * Names, labels, buildings and every other layer are skipped unread, so the map has no words and no brand on it.
 * The layer and kind names are the Protomaps basemap's.
 */

/** Every path is x, y, x, y in tile units: 0 to 1 across the tile, a little outside it at the edges. */
export interface Shapes {
  /** 0 highways, 1 main roads, 2 smaller roads. */
  roads: [Float32Array[], Float32Array[], Float32Array[]];
  /** Rings. Outer rings and holes wind opposite ways, so fill them together with the nonzero rule. */
  water: Float32Array[];
}

const RANK: Record<string, 0 | 1 | 2> = { highway: 0, major_road: 1, medium_road: 2, minor_road: 2 };
const text = new TextDecoder();

class Reader {
  p: number;
  readonly b: Uint8Array;
  readonly end: number;
  constructor(b: Uint8Array, p = 0, end = b.length) { this.b = b; this.p = p; this.end = end; }
  varint(): number {
    let v = 0, mul = 1;
    for (;;) {
      if (this.p >= this.end) throw new Error('map: tile cut short');
      const byte = this.b[this.p++]; v += (byte & 127) * mul; mul *= 128;
      if (byte < 128) return v;
    }
  }
  /** A length-delimited field, as a reader over its bytes. */
  sub(): Reader {
    const len = this.varint(), r = new Reader(this.b, this.p, this.p + len);
    if (r.end > this.end) throw new Error('map: tile cut short');
    this.p = r.end;
    return r;
  }
  skip(wire: number): void {
    if (wire === 0) this.varint(); else if (wire === 2) this.sub(); else if (wire === 5) this.p += 4; else if (wire === 1) this.p += 8;
    else throw new Error('map: wire type');
  }
  string(): string { const r = this.sub(); return text.decode(this.b.subarray(r.p, r.end)); }
  /** Calls `on` for each field. `on` returns false for a field it didn't read. */
  each(on: (field: number, wire: number) => boolean): void {
    while (this.p < this.end) { const tag = this.varint(), wire = tag & 7; if (!on(Math.floor(tag / 8), wire)) this.skip(wire); }
  }
}

const zigzag = (v: number): number => (v % 2 ? -(v + 1) / 2 : v / 2);

/** Geometry commands to paths. A polygon's ClosePath repeats the first point. */
function paths(g: Reader, extent: number): Float32Array[] {
  const out: Float32Array[] = [];
  let x = 0, y = 0, cur: number[] = [];
  const flush = () => { if (cur.length >= 4) out.push(Float32Array.from(cur)); cur = []; };
  while (g.p < g.end) {
    const cmd = g.varint(), op = cmd & 7;
    let count = Math.floor(cmd / 8);
    if (op === 7) { if (cur.length >= 4) cur.push(cur[0], cur[1]); flush(); continue; }
    if (op !== 1 && op !== 2) throw new Error('map: geometry command');
    for (; count > 0; count--) {
      x += zigzag(g.varint()); y += zigzag(g.varint());
      if (op === 1) flush();
      cur.push(x / extent, y / extent);
    }
  }
  flush();
  return out;
}

interface Feature { type: number; tags: number[]; geometry: Reader | null }

function feature(r: Reader): Feature {
  const f: Feature = { type: 0, tags: [], geometry: null };
  r.each((field, wire) => {
    if (field === 2 && wire === 2) { const t = r.sub(); while (t.p < t.end) f.tags.push(t.varint()); }
    else if (field === 3 && wire === 0) f.type = r.varint();
    else if (field === 4 && wire === 2) f.geometry = r.sub();
    else return false;
    return true;
  });
  return f;
}

/** Only string values are kept. The one tag the map reads, `kind`, is a string. */
function value(r: Reader): string | null {
  let v: string | null = null;
  r.each((field, wire) => { if (field !== 1 || wire !== 2) return false; v = r.string(); return true; });
  return v;
}

function layer(l: Reader, shapes: Shapes): void {
  let name = '', extent = 4096;
  const keys: string[] = [], values: (string | null)[] = [], features: Reader[] = [];
  l.each((field, wire) => {
    if (field === 1 && wire === 2) name = l.string();
    else if (field === 2 && wire === 2) features.push(l.sub());
    else if (field === 3 && wire === 2) keys.push(l.string());
    else if (field === 4 && wire === 2) values.push(value(l.sub()));
    else if (field === 5 && wire === 0) extent = l.varint();
    else return false;
    return true;
  });
  if ((name !== 'roads' && name !== 'water') || extent <= 0) return;
  for (const r of features) {
    const f = feature(r);
    if (!f.geometry) continue;
    if (name === 'water') { if (f.type === 3) shapes.water.push(...paths(f.geometry, extent)); continue; }
    if (f.type !== 2) continue;
    let kind: string | null = null;
    for (let i = 0; i + 1 < f.tags.length; i += 2) if (keys[f.tags[i]] === 'kind') kind = values[f.tags[i + 1]] ?? null;
    const rank = kind == null ? undefined : RANK[kind];
    if (rank != null) shapes.roads[rank].push(...paths(f.geometry, extent));
  }
}

export function readTile(bytes: Uint8Array): Shapes {
  const shapes: Shapes = { roads: [[], [], []], water: [] }, r = new Reader(bytes);
  r.each((field, wire) => { if (field !== 3 || wire !== 2) return false; layer(r.sub(), shapes); return true; });
  return shapes;
}

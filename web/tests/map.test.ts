import { describe, expect, it } from 'vitest';
import { buildArchive, fixtureArchive, fixtureTile } from '../scripts/fixture-map';
import { MIN_AREA_KM, cover, covered, mercX, mercY, tileKm, worldPerKm } from '../src/map/geo';
import { readTile } from '../src/map/mvt';
import { openArchive, parseDirectory, tileId, type ReadRange } from '../src/map/pmtiles';
import { sampleStreets } from '../src/map/streets';
import { mulberry } from '../src/particles/rng';

// The real map under section 02: which tiles are asked for, and reading them out of one PMTiles archive.

const reader = (archive: Uint8Array, asked: [number, number][] = []): ReadRange => async (from, length) => {
  asked.push([from, length]);
  return archive.subarray(from, Math.min(archive.length, from + length));
};

describe('tile cover', () => {
  it('never asks for an area under 20 km wide, wherever the circle is and however small', () => {
    const r = mulberry(11);
    for (let i = 0; i < 3000; i++) {
      const lat = r() * 140 - 70, lon = r() * 360 - 180, radius = r() < .5 ? r() * 5 : r() * 1500;
      for (const across of [3, 6]) {
        const tiles = cover(lat, lon, radius * 2.6, across, 0, 15), z = tiles[0].z, n = 2 ** z;
        const xs = tiles.map((t) => t.x), ys = tiles.map((t) => t.y);
        const wide = (Math.max(...xs) - Math.min(...xs) + 1) * tileKm(z, lat), tall = (Math.max(...ys) - Math.min(...ys) + 1) * tileKm(z, lat);
        expect(wide, `${lat},${lon} r${radius}`).toBeGreaterThanOrEqual(MIN_AREA_KM);
        expect(tall, `${lat},${lon} r${radius}`).toBeGreaterThanOrEqual(MIN_AREA_KM);
        // The whole 20 km square is on the tiles, not just its centre.
        const half = (Math.max(MIN_AREA_KM, radius * 2.6) / 2) * worldPerKm(lat) * .999;
        expect(Math.min(...xs) / n).toBeLessThanOrEqual(mercX(lon) - Math.min(half, .4995));
        expect((Math.max(...xs) + 1) / n).toBeGreaterThanOrEqual(mercX(lon) + Math.min(half, .4995));
        expect(tiles.length).toBeLessThanOrEqual((across + 1) ** 2);
        expect(tiles.every((t) => t.z === z)).toBe(true);
        expect(covered(tiles, lat, lon)).toBe(true);
      }
    }
  });

  it('picks the zoom from the width of the circle and the deepest zoom the archive has', () => {
    const a = cover(32.78, -96.8, 52, 3, 0, 15);
    expect(a).toEqual(cover(32.78, -96.8, 52, 3, 0, 15));
    expect(a[0].z).toBe(10);
    expect(cover(32.78, -96.8, 40, 6, 0, 15)[0].z).toBe(12);
    expect(cover(32.78, -96.8, 40, 6, 0, 11)[0].z).toBe(11);
  });

  it('knows when a point is off the tiles it holds', () => {
    const tiles = cover(32.78, -96.8, 52, 3, 0, 15);
    expect(covered(tiles, 32.9, -96.6)).toBe(true);
    expect(covered(tiles, 35.2, -96.8)).toBe(false);
    expect(covered(tiles, 32.78, -80)).toBe(false);
  });

  it('wraps across the 180th meridian', () => {
    const tiles = cover(-17, 179.99, 100, 3, 0, 15), n = 2 ** tiles[0].z;
    expect(tiles.some((t) => t.x >= n)).toBe(true);
    expect(covered(tiles, -17, -179.99)).toBe(true);
  });
});

describe('PMTiles reader', () => {
  it('numbers tiles along the Hilbert curve as the PMTiles v3 spec does', () => {
    expect([[0, 0, 0], [1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0], [2, 0, 0], [12, 0, 0]].map(([z, x, y]) => tileId(z, x, y))).toEqual([0, 1, 2, 3, 4, 5, 5592405]);
    const seen = new Set<number>();
    for (let x = 0; x < 16; x++) for (let y = 0; y < 16; y++) seen.add(tileId(4, x, y));
    expect(seen.size).toBe(256);
    expect(Math.min(...seen)).toBe(85);
    expect(Math.max(...seen)).toBe(340);
  });

  for (const leafSize of [0, 100]) {
    it(`reads a tile with ${leafSize ? '3 requests through a leaf directory' : '2 requests'}`, async () => {
      const asked: [number, number][] = [], archive = fixtureArchive(32.78, -96.8, leafSize);
      const a = await openArchive(reader(archive, asked));
      expect([a.minZoom, a.maxZoom]).toEqual([0, 13]);
      expect(asked).toEqual([[0, 16384]]);
      const n = 2 ** 12, x = Math.floor(mercX(-96.8) * n), y = Math.floor(mercY(32.78) * n);
      const bytes = await a.tile(12, x, y);
      expect(bytes).toEqual(fixtureTile(12, x, y));
      expect(asked).toHaveLength(leafSize ? 3 : 2);
      // A second tile from the same leaf asks for the leaf once.
      await a.tile(12, x + 1, y);
      expect(asked).toHaveLength(leafSize ? 4 : 3);
      // The same tile, asked for one world to the left.
      expect(await a.tile(12, x - n, y)).toEqual(bytes);
      expect(await a.tile(12, 5, 5)).toBeNull();
      expect(await a.tile(14, x * 4, y * 4)).toBeNull();
    });
  }

  it('refuses a file that is not a PMTiles v3 archive of vector tiles', async () => {
    const good = fixtureArchive();
    const broken = (change: (b: Uint8Array) => void) => { const b = Uint8Array.from(good); change(b); return openArchive(reader(b)); };
    await expect(openArchive(reader(new TextEncoder().encode('<!doctype html><title>miiror</title>')))).rejects.toThrow(/PMTiles/);
    await expect(broken((b) => { b[7] = 2; })).rejects.toThrow(/PMTiles/);
    await expect(broken((b) => { b[99] = 2; })).rejects.toThrow(/vector/);
    await expect(broken((b) => { b[98] = 3; })).rejects.toThrow(/compression/);
    await expect(broken((b) => { b[19] = 1; })).rejects.toThrow(/too large/);
  });

  it('stops at a directory that is cut short', () => {
    expect(() => parseDirectory(Uint8Array.from([3, 1, 1]))).toThrow(/cut short/);
    expect(() => parseDirectory(Uint8Array.from([200, 1]))).toThrow(/count/);
  });

  it('says a tile is missing when it falls between 2 entries', async () => {
    const a = await openArchive(reader(buildArchive([{ z: 1, x: 0, y: 0, bytes: fixtureTile(1, 0, 0) }, { z: 1, x: 1, y: 1, bytes: fixtureTile(1, 1, 1) }])));
    expect(await a.tile(1, 0, 0)).toEqual(fixtureTile(1, 0, 0));
    expect(await a.tile(1, 0, 1)).toBeNull();
    expect(await a.tile(1, 1, 1)).toEqual(fixtureTile(1, 1, 1));
    expect(await a.tile(0, 0, 0)).toBeNull();
  });
});

describe('vector tile reader', () => {
  const shapes = readTile(fixtureTile(12, 955, 1680));

  it('reads roads by rank and water, and nothing else', () => {
    // Zoom 12: 2 main roads and 8 small roads each way, and a highway on every other tile edge.
    expect(shapes.roads[1]).toHaveLength(4);
    expect(shapes.roads[2]).toHaveLength(16);
    expect(shapes.roads[0].length).toBeLessThanOrEqual(2);
    // The footpath and the places layer are not drawn.
    const all = shapes.roads.flat();
    expect(all.some((l) => l.length === 4 && l[0] === 0 && l[1] === 0 && l[2] === 1 && l[3] === 1)).toBe(false);
    for (const l of all) for (const v of l) { expect(v).toBeGreaterThanOrEqual(-.02); expect(v).toBeLessThanOrEqual(1.02); }
    expect(shapes.roads[2].some((l) => l.length === 6)).toBe(true);
  });

  it('closes every water ring', () => {
    const river = readTile(fixtureTile(10, 236, 420)).water;
    expect(river.length).toBeGreaterThan(0);
    for (const ring of river) { expect(ring.length).toBe(10); expect([ring[8], ring[9]]).toEqual([ring[0], ring[1]]); }
  });

  it('throws on a tile that is cut short, so the page falls back', () => {
    const bytes = fixtureTile(12, 955, 1680);
    expect(() => readTile(bytes.subarray(0, bytes.length - 9))).toThrow(/cut short/);
    expect(readTile(new Uint8Array(0))).toEqual({ roads: [[], [], []], water: [] });
  });
});

describe('particles on real streets', () => {
  const tile = { z: 12, x: 955, y: 1680 }, n = 2 ** 12;
  const shapes = readTile(fixtureTile(12, 955, 1680));
  const cx = (tile.x + .5) / n, cy = (tile.y + .5) / n, worldPerUnit = 1 / n / 2;

  it('puts every point on a road in view', () => {
    const pts = sampleStreets([{ tile, shapes }], cx, cy, worldPerUnit, .95, 5000, mulberry(7));
    expect(pts).toHaveLength(15000);
    // Small roads are 1/8 of a tile apart, which is a quarter of a stage unit here.
    const off = (v: number) => Math.abs(v / .25 - Math.round(v / .25)) * .25;
    for (let i = 0; i < 5000; i++) {
      const x = pts[3 * i], y = pts[3 * i + 1];
      expect(Math.abs(x)).toBeLessThanOrEqual(1.04);
      expect(Math.min(off(x), off(y))).toBeLessThan(.005);
    }
  });

  it('keeps the part in view of a road that crosses the whole tile in one segment', () => {
    // 16 times closer: the view is an eighth of a stage unit of tile, and every road segment is longer than the view.
    const pts = sampleStreets([{ tile, shapes }], cx, cy, worldPerUnit / 16, .95, 2000, mulberry(7));
    for (let i = 0; i < 2000; i++) {
      expect(Math.abs(pts[3 * i])).toBeLessThanOrEqual(1.51);
      expect(Math.abs(pts[3 * i + 1])).toBeLessThanOrEqual(1.51);
      // Not the circle: with roads in view, no point is placed by the fallback.
      expect(Math.min(Math.abs(pts[3 * i]), Math.abs(pts[3 * i + 1]))).toBeLessThan(.005);
    }
  });

  it('traces the circle when there is no road in view, and makes nothing up', () => {
    const pts = sampleStreets([{ tile, shapes: { roads: [[], [], []], water: [] } }], cx, cy, worldPerUnit, .5, 400, mulberry(7));
    for (let i = 0; i < 400; i++) expect(Math.hypot(pts[3 * i], pts[3 * i + 1])).toBeCloseTo(.5, 1);
  });
});

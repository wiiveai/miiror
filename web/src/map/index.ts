import './map.css';
import { $, el, reducedMotion } from '../dom';
import type { Particles } from '../particles';
import { mulberry } from '../particles/rng';
import { draw, type Loaded } from './draw';
import { MAX_RADIUS_KM, MIN_AREA_KM, cover, covered, mercX, mercY, tileKm, worldPerKm, type Tile } from './geo';
import { readTile } from './mvt';
import { openArchive, readRange, type Archive, type ReadRange } from './pmtiles';
import { sampleStreets } from './streets';

/**
 * Section 02's real map: streets and water from our own tiles, drawn on a canvas in the stage, under the particles.
 *
 * Which tiles are asked for depends on one thing: the network circle in the readout, which the edge worked out itself.
 * The browser's own position never picks a tile. It moves the view over tiles that are already here.
 * From the moment the button is pressed the map asks for nothing more, so no request can follow the position.
 * If the tiles don't come, nothing here shows and the made-up particle streets stay.
 */
export interface RealMap {
  /** Asks for the tiles around the network circle. Runs once. */
  load(): void;
  /** The circle is now `km` in radius: 1 from the network, 2 from timing, 3 from the browser. False when the real map isn't up, and the caller draws the made-up one. */
  circle(step: 1 | 2 | 3, km: number): boolean;
  /** The button is on screen. Asks for finer tiles of the same circle, so they're here before anyone presses it. */
  near(): void;
  /** The button was pressed. Every request for the archive from now on is refused in the page, before it's made. */
  pressed(): void;
  /** Centres the map on the browser's position. Kept in this closure, drawn on this canvas, sent nowhere. */
  pin(lat: number, lon: number): void;
}

export interface Net { lat: number; lon: number; km: number }

/** The stage shows about 2.5 times the circle's radius across, plus a margin. */
const VIEW = 2.6;
/** A circle fills the stage at step 1 and leaves room around it after. In stage units, like the particle layer's ring. */
const RING = { 1: .95, 2: .55, 3: .55 } as const;
/** The view never goes closer than an eighth of a tile per stage unit: past that the tiles have nothing more to show. */
const closest = (z: number, lat: number): number => Math.max(.6, tileKm(z, lat) / 8);

export function createRealMap(particles: Particles, stage: HTMLElement, net: Net | null, read: ReadRange = readRange): RealMap {
  const none: RealMap = { load() {}, circle: () => false, near() {}, pressed() {}, pin() {} };
  if (!net || !(net.km > 0) || net.km > MAX_RADIUS_KM) return none;
  const RM = reducedMotion(), kmToWorld = worldPerKm(net.lat);
  const canvas = el('canvas', 'realmap');
  const ctx = canvas.getContext('2d');
  if (!ctx) return none;
  canvas.setAttribute('aria-hidden', 'true');
  stage.prepend(canvas);

  let status: 'idle' | 'loading' | 'up' | 'off' = 'idle';
  let archive: Archive | null = null, base: Loaded[] = [], fine: Loaded[] | null = null, wantFine = false, askedFine = false, frozen = false;
  const guarded: ReadRange = (from, length) => (frozen ? Promise.reject(new Error('map: asked for nothing after the press')) : read(from, length));
  let step: 1 | 2 | 3 = 1, km = net.km, pinAt: { x: number; y: number; lat: number; lon: number } | null = null;
  const now = { cx: mercX(net.lon), cy: mercY(net.lat), kmPerUnit: net.km / RING[1] }, to = { ...now };
  let drawn = '';

  const fetchAll = async (a: Archive, tiles: Tile[]): Promise<Loaded[]> => Promise.all(tiles.map(async (tile) => {
    const bytes = await a.tile(tile.z, tile.x, tile.y);
    if (!bytes) throw new Error('map: a tile is missing');
    return { tile, shapes: readTile(bytes) };
  }));

  /** The finer tiles once they're here and the pin is on them. The first set until then. */
  const inUse = (): Loaded[] => (fine && pinAt && covered(fine.map((t) => t.tile), pinAt.lat, pinAt.lon) ? fine : base);

  /** Works out the view for the latest circle and hands the particle layer the roads in it. */
  function apply(): void {
    const tiles = inUse(), floor = pinAt ? closest(tiles[0].tile.z, net!.lat) : 0;
    to.kmPerUnit = Math.max(floor, km / RING[step]);
    if (pinAt) { to.cx = pinAt.x; to.cy = pinAt.y; }
    // To scale, except that a circle a few metres wide would be a dot: the label carries the number.
    const ring = Math.min(.95, Math.max(pinAt ? .1 : .03, km / to.kmPerUnit));
    particles.setMap(ring, 1);
    particles.setStreets(sampleStreets(tiles, to.cx, to.cy, to.kmPerUnit * kmToWorld, ring, particles.count, mulberry(7)));
  }

  function frame(): void {
    if (status !== 'up') return;
    requestAnimationFrame(frame);
    const w = stage.clientWidth, h = stage.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
    if (!w || !h) return;
    const ease = RM ? 1 : .06;
    now.cx += (to.cx - now.cx) * ease; now.cy += (to.cy - now.cy) * ease; now.kmPerUnit *= (to.kmPerUnit / now.kmPerUnit) ** ease;
    const unit = Math.min(w, h) * .42, tiles = inUse(), color = getComputedStyle(canvas).color;
    const key = [w, h, dpr, color, tiles === fine, now.cx.toFixed(9), now.cy.toFixed(9), now.kmPerUnit.toPrecision(5)].join();
    if (key === drawn) return;
    drawn = key;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
    draw(ctx!, w, h, dpr, color, tiles, { cx: now.cx, cy: now.cy, pxPerWorld: unit / (now.kmPerUnit * kmToWorld) });
    // For the tests: the scale and what was fetched. Never a position.
    canvas.dataset.kmPerPx = (now.kmPerUnit / unit).toPrecision(4);
  }

  function off(): void {
    status = 'off';
    canvas.classList.remove('on');
    $('#mapSrc').hidden = true;
    particles.setStreets(null);
  }

  /** The finer tiles: the network circle itself, at the deepest zoom where it's 6 tiles wide or fewer. 49 at most. */
  function finer(): void {
    if (!wantFine || askedFine || frozen || status !== 'up' || !archive) return;
    askedFine = true;
    const tiles = cover(net!.lat, net!.lon, Math.max(MIN_AREA_KM, net!.km * 2), 6, archive.minZoom, archive.maxZoom);
    if (tiles[0].z <= base[0].tile.z) return;
    void fetchAll(archive, tiles).then((loaded) => {
      if (status !== 'up') return;
      fine = loaded; canvas.dataset.fine = String(loaded.length); canvas.dataset.fineZ = String(loaded[0].tile.z);
      apply();
    }, () => { /* The first tiles still draw. */ });
  }

  return {
    load() {
      if (status !== 'idle') return;
      status = 'loading';
      void (async () => {
        try {
          archive = await openArchive(guarded);
          base = await fetchAll(archive, cover(net.lat, net.lon, net.km * VIEW, 3, archive.minZoom, archive.maxZoom));
        } catch { status = 'off'; return; }
        if (status !== 'loading') return;
        status = 'up';
        canvas.dataset.tiles = String(base.length); canvas.dataset.z = String(base[0].tile.z);
        canvas.classList.add('on');
        $('#mapSrc').hidden = false;
        apply();
        Object.assign(now, to);
        requestAnimationFrame(frame);
        finer();
      })();
    },
    circle(s, r) {
      step = s; km = r;
      if (status !== 'up') return false;
      apply();
      return true;
    },
    near() { wantFine = true; finer(); },
    pressed() { frozen = true; },
    pin(lat, lon) {
      if (status !== 'up') return;
      // A position off the tiles we hold would need new tiles, and asking for them would say where it is. So the real map steps aside.
      if (!covered(base.map((t) => t.tile), lat, lon)) { off(); return; }
      const x = [-1, 0, 1].map((k) => mercX(lon) + k).reduce((a, b) => (Math.abs(b - now.cx) < Math.abs(a - now.cx) ? b : a));
      pinAt = { x, y: mercY(lat), lat, lon };
    },
  };
}

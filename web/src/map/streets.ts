import type { Rng } from '../particles/rng';
import type { Loaded } from './draw';

/** How far from the centre a particle may sit, in stage units. The made-up streets use the same reach. */
const REACH = 1.5;
/** Highways draw 3 times the particles of a small road of the same length. */
const WEIGHT = [3, 2, 1];

/** The part of a segment inside the square of REACH around the centre, or null. A road can cross the whole view in one segment. */
function clip(ax: number, ay: number, bx: number, by: number): [number, number, number, number] | null {
  const dx = bx - ax, dy = by - ay;
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, ax + REACH], [dx, REACH - ax], [-dy, ay + REACH], [dy, REACH - ay]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  return [ax + dx * t0, ay + dy * t0, ax + dx * t1, ay + dy * t1];
}

/**
 * Where the particle layer's points go when the real map is up: `n` points along the real roads in view.
 * x, y, 0 per point, in stage units around the centre, y up, like the other flat shape.
 * With no road in view the points trace the circle, so nothing made up is drawn over a real map.
 */
export function sampleStreets(tiles: readonly Loaded[], cx: number, cy: number, worldPerUnit: number, ring: number, n: number, r: Rng): Float32Array {
  const seg: number[] = [], upTo: number[] = [];
  let total = 0;
  for (const { tile, shapes } of tiles) {
    const size = 1 / 2 ** tile.z, ox = tile.x * size - cx, oy = tile.y * size - cy, k = size / worldPerUnit;
    shapes.roads.forEach((lines, rank) => {
      for (const l of lines) for (let i = 0; i + 3 < l.length; i += 2) {
        const mx = (l[i] + l[i + 2]) / 2, my = (l[i + 1] + l[i + 3]) / 2;
        // The part past the tile's edge is in the neighbour too.
        if (mx < 0 || mx >= 1 || my < 0 || my >= 1) continue;
        const ax = ox / worldPerUnit + l[i] * k, ay = -(oy / worldPerUnit + l[i + 1] * k), bx = ox / worldPerUnit + l[i + 2] * k, by = -(oy / worldPerUnit + l[i + 3] * k);
        const c = clip(ax, ay, bx, by);
        if (!c) continue;
        total += Math.hypot(c[2] - c[0], c[3] - c[1]) * WEIGHT[rank];
        seg.push(c[0], c[1], c[2], c[3]); upTo.push(total);
      }
    });
  }
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    let x: number, y: number;
    if (total > 0) {
      const at = r() * total;
      let lo = 0, hi = upTo.length - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (upTo[mid] < at) lo = mid + 1; else hi = mid; }
      const t = r(), s = lo * 4;
      x = seg[s] + (seg[s + 2] - seg[s]) * t; y = seg[s + 1] + (seg[s + 3] - seg[s + 1]) * t;
    } else { const t = r() * Math.PI * 2; x = Math.cos(t) * ring; y = Math.sin(t) * ring; }
    a[3 * i] = x + (r() - .5) * .007; a[3 * i + 1] = y + (r() - .5) * .007;
  }
  return a;
}

import type { Rng } from '../rng';

/** A street grid with one diagonal and one empty block. It shows until the real map's tiles arrive, and for good when they don't (src/map). */
export function genMap(r: Rng, n: number): Float32Array {
  const a = new Float32Array(n * 3), L = 1.25;
  for (let i = 0; i < n; i++) {
    let x: number, y: number, tries = 0;
    do {
      const u = r(), k = r() < .42 ? (Math.floor(r() * 5) - 2) * 3 : Math.floor(r() * 17) - 8, t = (r() * 2 - 1) * L;
      if (u < .46) { x = t; y = k * .21 + t * .05; }
      else if (u < .92) { x = k * .21 - t * .05; y = t; }
      else { x = t; y = t * .62 + .12; }
    } while (x > .3 && x < .72 && y > -.66 && y < -.24 && ++tries < 20);
    a[3 * i] = x + (r() - .5) * .007; a[3 * i + 1] = y + (r() - .5) * .007; a[3 * i + 2] = 0;
  }
  return a;
}

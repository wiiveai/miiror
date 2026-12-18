import { cyrb } from '../../signals/hash';
import type { Rng } from '../rng';

/** A fingerprint. The ridge breaks come from the device seed, so each device draws its own. */
export function genPrint(r: Rng, n: number, seed: number): Float32Array {
  const a = new Float32Array(n * 3), ph = r() * 6.28, ph2 = r() * 6.28, tw = .06 + r() * .1;
  for (let i = 0; i < n; i++) {
    let x: number, y: number, tries = 0;
    do {
      const ridge = 2 + Math.floor(r() * 26), th = r() * 6.2832;
      const rad = ridge * .036 * (1 + tw * Math.sin(2 * th + ridge * .5 + ph) + .05 * Math.sin(5 * th + ph2));
      x = rad * Math.cos(th) * .78; y = rad * Math.sin(th) + .14 * (1 - rad);
      const cell = cyrb(`${ridge}:${Math.floor(th * 5)}`, seed) % 100;
      if (cell < 11) { x = 9; }
    } while (((x / .62) ** 2 + (y / .9) ** 2 > 1) && ++tries < 30);
    a[3 * i] = x + (r() - .5) * .006; a[3 * i + 1] = y + (r() - .5) * .006; a[3 * i + 2] = 0;
  }
  return a;
}

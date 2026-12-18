import { gauss, type Rng } from '../rng';

/** The figure again, smaller, inside a ring: you, held. */
export function genHeld(fig: Float32Array, r: Rng, n: number): Float32Array {
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    if (r() < .24) { const th = r() * 6.2832, rad = 1.02 + gauss(r) * .006; a[3 * i] = Math.cos(th) * rad; a[3 * i + 1] = Math.sin(th) * rad; a[3 * i + 2] = 0; }
    else { a[3 * i] = fig[3 * i] * .72; a[3 * i + 1] = fig[3 * i + 1] * .72 - .04; a[3 * i + 2] = fig[3 * i + 2] * .72; }
  }
  return a;
}

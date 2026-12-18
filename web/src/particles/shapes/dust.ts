import type { Rng } from '../rng';

/** Loose particles drifting across the whole viewport: a home position for each, in 0..1. */
export function genDust(r: Rng, n: number): Float32Array {
  const a = new Float32Array(n * 2);
  for (let i = 0; i < n * 2; i++) a[i] = r();
  return a;
}

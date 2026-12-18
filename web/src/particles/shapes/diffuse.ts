import type { Rng } from '../rng';

/** Per particle: which company it flows to, where along the way it starts, and whether it sits, clusters or travels. */
export function genDiffuse(r: Rng, n: number, nodes: number): Float32Array {
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[3 * i] = Math.floor(r() * nodes); a[3 * i + 1] = r(); a[3 * i + 2] = r(); }
  return a;
}

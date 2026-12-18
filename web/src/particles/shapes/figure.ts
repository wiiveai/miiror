import type { Rng } from '../rng';

/** A head-and-shoulders figure. `dims` is 3 for the WebGL layer and 2 for the flat share card. */
export function genFigure(r: Rng, n: number, dims: 2 | 3 = 3, band = .024): Float32Array {
  const a = new Float32Array(n * dims);
  for (let i = 0; i < n; i++) {
    let x: number, y: number, z = 0;
    const u = r(), sg = dims === 3 ? (r() < .5 ? 1 : -1) : 1;
    if (u < .36) { const th = r() * 6.2832, rad = Math.pow(r(), .42); x = Math.cos(th) * rad * .27; y = .42 + Math.sin(th) * rad * .34; z = Math.sqrt(Math.max(0, 1 - rad * rad)) * .27 * sg; }
    else if (u < .42) { x = (r() - .5) * .2; y = -.02 + r() * .16; if (dims === 3) z = (r() - .5) * .16; }
    else { const d = Math.pow(r(), 1.25) * .92, w = .16 + .7 * (1 - Math.exp(-d / .085)) + d * .08, e = (r() < .5 ? 1 : -1) * Math.pow(r(), .62); x = e * w; y = -.1 - d; z = Math.sqrt(Math.max(0, 1 - e * e)) * .2 * sg; }
    if (r() < .7) y = Math.round(y / band) * band;
    if (y < -.45 && r() < (-.45 - y) / .7) { const f = r() * r(); y -= f * .3; x += (r() - .5) * f * .5; }
    a[dims * i] = x; a[dims * i + 1] = y + .14;
    if (dims === 3) a[3 * i + 2] = z;
  }
  return a;
}

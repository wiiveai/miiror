export type Rng = () => number;

/** mulberry32: a small seeded generator, so a shape is the same on every frame and every reload. */
export function mulberry(a: number): Rng {
  return () => {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

export const gauss = (r: Rng): number => (r() + r() + r() + r() - 2) / 2;

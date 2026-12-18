export type Mode = 'figure' | 'held' | 'print' | 'map' | 'diffuse' | 'dust';

/** kind: 0 dust, 1 a 3D point cloud, 2 a flat zoomable map, 3 flows out to the companies. */
export const MODES: Record<Mode, { kind: 0 | 1 | 2 | 3; fill: number; alpha: number; size: number }> = {
  figure: { kind: 1, fill: 1, alpha: .5, size: 1.7 }, held: { kind: 1, fill: 1, alpha: .62, size: 1.7 },
  print: { kind: 1, fill: .92, alpha: .55, size: 1.6 }, map: { kind: 2, fill: .94, alpha: .8, size: 1.8 },
  diffuse: { kind: 3, fill: 1, alpha: .5, size: 1.6 }, dust: { kind: 0, fill: 0, alpha: .32, size: 1.5 },
};

export const isMode = (m: string | undefined): m is Mode => !!m && m in MODES;

export { genDiffuse } from './diffuse';
export { genDust } from './dust';
export { genFigure } from './figure';
export { genHeld } from './held';
export { genMap } from './map';
export { genPrint } from './print';

import { cyrb, hex } from './hash';

export interface DeviceIdParts {
  gpu: string | null;
  cores: number | null;
  mem: number | null;
  screen: string;
  tz: string;
  langs: readonly string[];
  canvas: string | null;
  fonts: readonly string[];
  os: string;
}

/** The ID the browser rebuilds from its hardware on every load. It's computed here and never stored or sent. */
export function deviceId(p: DeviceIdParts): string {
  const h = hex([p.gpu, p.cores, p.mem, p.screen, p.tz, p.langs, p.canvas, p.fonts, p.os].join('|'), 12, 3);
  return `${h.slice(0, 4)}·${h.slice(4, 8)}·${h.slice(8)}`;
}

/** Seeds the fingerprint and map particle shapes, so each device gets its own. */
export const deviceSeed = (id: string): number => cyrb(id, 11) >>> 0;

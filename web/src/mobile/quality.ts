export interface Device { width: number; cores: number; memory?: number }

const PHONE = { low: 4500, mid: 7000, high: 11000 };
export const FLOOR = 2500;

/** How many points the device starts with. Cores and memory are what the browser reports, so it's a first guess the governor corrects. */
export function pickCount({ width, cores, memory }: Device): number {
  if (width >= 900) return cores >= 8 ? 30000 : 18000;
  if (cores <= 4 || (memory !== undefined && memory <= 3)) return PHONE.low;
  if (cores >= 8 && memory !== undefined && memory >= 8) return PHONE.high;
  return PHONE.mid;
}

export interface Quality {
  readonly max: number;
  /** How many points to move and draw this frame. */
  count(): number;
  /** Call once per animation frame. Cuts the count by a fifth after 30 frames that averaged under 54 fps. Never raises it again. */
  frame(now: number): void;
}

export function createQuality(device: Device, onChange: (count: number) => void = () => {}): Quality {
  const max = pickCount(device), floor = Math.min(FLOOR, max);
  let n = max, last = 0, sum = 0, seen = 0;
  return {
    max,
    count: () => n,
    frame(now) {
      const dt = now - last; last = now;
      if (dt <= 0 || dt > 100) { sum = seen = 0; return; }
      sum += dt; seen++;
      if (seen < 30) return;
      const slow = sum / seen > 18.5 && n > floor;
      sum = seen = 0;
      if (!slow) return;
      n = Math.max(floor, Math.round(n * .8));
      onChange(n);
    },
  };
}

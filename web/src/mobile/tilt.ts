export interface Tilt { x: number; y: number }

const RANGE = 30;
const clamp = (v: number) => Math.max(-1, Math.min(1, v));

/** Reads beta (front to back) and gamma (left to right) in the screen's own frame, so a turned phone still moves the right way. */
export function axes(beta: number, gamma: number, angle: number): { h: number; v: number } {
  switch (((angle % 360) + 360) % 360) {
    case 90: return { h: beta, v: -gamma };
    case 180: return { h: -gamma, v: -beta };
    case 270: return { h: -beta, v: gamma };
    default: return { h: gamma, v: beta };
  }
}

/**
 * Turns orientation events into -1..1 on each axis, measured from where the phone was first held.
 * That neutral drifts toward the current pose, so it never needs setting by hand.
 */
export function createTiltReader(): { read(beta: number, gamma: number, angle: number): Tilt } {
  let h0: number | null = null, v0 = 0;
  return {
    read(beta, gamma, angle) {
      const { h, v } = axes(beta, gamma, angle);
      if (h0 === null) { h0 = h; v0 = v; }
      h0 += (h - h0) * .004; v0 += (v - v0) * .004;
      return { x: clamp((h - h0) / RANGE), y: clamp((v - v0) / RANGE) };
    },
  };
}

type Ask = () => Promise<'granted' | 'denied'>;

/** iOS asks the person. Other browsers need no prompt, and are still asked for by a button press. */
export function permission(): Ask | null {
  if (typeof DeviceOrientationEvent === 'undefined') return null;
  const api = DeviceOrientationEvent as unknown as { requestPermission?: Ask };
  return api.requestPermission ? () => api.requestPermission!() : () => Promise.resolve('granted');
}

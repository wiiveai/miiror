import './still.css';

/** What the still layer needs to know about one frame. Sizes are in CSS pixels. */
export interface StillView {
  w: number;
  h: number;
  dpr: number;
  light: boolean;
  alpha: number;
  size: number;
  /** True for a formed shape, false for dust. Shapes are drawn stronger on the light theme, as in the shader. */
  formed: boolean;
  /** The map's ring, when it's up: points inside are brighter, points outside are dimmer. */
  ring: { x: number; y: number; r: number } | null;
}

export interface Still {
  /** Puts the 2D canvas up in place of the WebGL one, or takes it down. */
  show(on: boolean): void;
  /** The 2D canvas's own CSS height, or 0 when it isn't up. */
  height(): number;
  /** Limits where it draws, as the phone layout does for the WebGL canvas. */
  clip(path: string): void;
  /** Keeps a copy of what's drawn now, so the next shape can fade in over it. */
  hold(): void;
  /** Draws the points. `mix` is 0..1: how far the new shape has faded in over the held one. */
  paint(pos: Float32Array, seeds: Float32Array, n: number, view: StillView, mix: number): void;
}

const MAX_POINTS = 7000, HUES = 24, STRIDE = 7919;
const DARK = Array.from({ length: HUES }, (_, i) => `hsl(${i * 360 / HUES} 90% 82%)`);
const LIGHT = Array.from({ length: HUES }, (_, i) => `hsl(${i * 360 / HUES} 35% 14%)`);

/**
 * The page with no WebGL: the same shapes, drawn once with 2D canvas and left still.
 * It's used when the browser has no WebGL, when the context is lost, and when the shader won't build.
 * With no 2D canvas either, it draws nothing and the page reads fine without it.
 */
export function createStill(gl: HTMLCanvasElement): Still {
  let cv: HTMLCanvasElement | null = null, c: CanvasRenderingContext2D | null = null;
  let back: HTMLCanvasElement | null = null, held = false;
  return {
    show(on) {
      if (on && !cv) {
        cv = document.createElement('canvas'); cv.id = 'gl2d'; cv.setAttribute('aria-hidden', 'true');
        gl.after(cv);
        try { c = cv.getContext('2d'); } catch { c = null; }
      }
      if (cv) cv.hidden = !on;
      held = false;
    },
    height: () => cv?.clientHeight ?? 0,
    clip(path) { if (cv) cv.style.clipPath = path; },
    hold() {
      if (!cv || !c || !cv.width || !cv.height) return;
      back ??= document.createElement('canvas');
      back.width = cv.width; back.height = cv.height;
      const b = back.getContext('2d');
      if (b) { b.drawImage(cv, 0, 0); held = true; }
    },
    paint(pos, seeds, n, v, mix) {
      if (!cv || !c) return;
      const w = Math.round(v.w * v.dpr), h = Math.round(v.h * v.dpr);
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; held = false; }
      c.setTransform(1, 0, 0, 1, 0, 0); c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1;
      c.clearRect(0, 0, w, h);
      if (mix >= 1) held = false;
      if (held && back && back.width === w && back.height === h) { c.globalAlpha = 1 - mix; c.drawImage(back, 0, 0); }
      c.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
      c.globalCompositeOperation = v.light ? 'source-over' : 'lighter';
      const step = Math.max(1, Math.ceil(n / MAX_POINTS)), colours = v.light ? LIGHT : DARK;
      const base = v.alpha * (v.light ? (v.formed ? 1.5 : .5) : 1) * (held ? mix : 1), r2 = v.ring ? v.ring.r * v.ring.r : 0;
      // A prime stride picks an even sample of the pool. A plain every-nth pick lines up with how the shapes are generated.
      for (let k = 0, i = 0; k < n; k += step, i = (i + STRIDE) % n) {
        const x = pos[2 * i], y = pos[2 * i + 1], seed = seeds[i];
        if (x < -4 || y < -4 || x > v.w + 4 || y > v.h + 4) continue;
        let boost = 1;
        if (v.ring) { const dx = x - v.ring.x, dy = y - v.ring.y; boost = dx * dx + dy * dy < r2 ? 1.3 : .3; }
        const hue = (x * .0012 + y * .0008 + seed * .16) % 1, s = v.size * (.6 + 1.7 * ((seed * 7.13) % 1)) * .8;
        c.globalAlpha = Math.min(1, base * boost);
        c.fillStyle = colours[Math.floor(hue * HUES) % HUES];
        c.fillRect(x - s / 2, y - s / 2, s, s);
      }
    },
  };
}

import { $$, reducedMotion } from '../dom';
import { gauss, mulberry } from './rng';
import { setupProgram, type Uniforms } from './shader';
import { clipFor } from '../mobile/clip';
import { createQuality } from '../mobile/quality';
import { MODES, genDiffuse, genDust, genFigure, genHeld, genMap, genPrint, type Mode } from './shapes';

export type { Mode } from './shapes';
export { isMode } from './shapes';

export interface Particles {
  /** Which shape to form, and the stage element it centres on. */
  setMode(mode: Mode, stage: HTMLElement | null): void;
  /** 0..1: how much of the figure has formed. */
  setReveal(v: number): void;
  /** The map's ring radius (in stage units) and zoom. */
  setMap(ring: number, zoom: number): void;
  setPointer(x: number, y: number): void;
  /** The phone's tilt, -1..1 on each axis, or null to follow the pointer. */
  setTilt(x: number, y: number): void;
  /** Where the section 05 streams end, in stage units. None, and the scene stays dust. */
  setNodes(nodes: readonly { x: number; y: number }[]): void;
  /** Builds the two shapes that are drawn from the device seed. */
  setSeed(seed: number): void;
  puff(strength?: number): void;
  /** Lets everything fall back to dust for good. */
  wipe(): void;
  resize(): void;
  start(): void;
}

/** The fixed WebGL layer behind the page: one pool of points that re-forms into each section's shape. */
export function createParticles(cv: HTMLCanvasElement, onRing: (diameterPx: number) => void): Particles {
  const RM = reducedMotion();
  const gl = cv.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
  let W = innerWidth, H = innerHeight, DPR = Math.min(devicePixelRatio || 1, 2);
  const q = createQuality({ width: W, cores: navigator.hardwareConcurrency || 4, memory: (navigator as { deviceMemory?: number }).deviceMemory }, (n) => { document.documentElement.dataset.particles = String(n); });
  const N = q.max;
  document.documentElement.dataset.particles = String(N);
  const P = new Float32Array(N * 2), V = new Float32Array(N * 2), SEED = new Float32Array(N), K = new Float32Array(N), OFF = new Float32Array(N * 2), LASTU = new Float32Array(N);
  const DUST = genDust(mulberry(4321), N);
  {
    const r = mulberry(1234);
    for (let i = 0; i < N; i++) {
      SEED[i] = r(); K[i] = .012 + r() * .04;
      OFF[2 * i] = gauss(r); OFF[2 * i + 1] = gauss(r);
      P[2 * i] = DUST[2 * i] * W; P[2 * i + 1] = DUST[2 * i + 1] * H;
    }
  }

  const figure = genFigure(mulberry(77), N);
  const SH: Partial<Record<Mode, Float32Array>> = {
    figure, held: genHeld(figure, mulberry(9), N),
  };

  let mode: Mode = 'figure', reveal = 0, light = 0, wiped = false;
  let tilt: { x: number; y: number } | null = null, mx = -999, my = -999, yaw = 0, pitch = 0, zoom = 1, ringR = .85, ringT = .85, zoomT = 1;
  let stageEl: HTMLElement | null = null, alphaNow = .5;
  let nodes: readonly { x: number; y: number }[] = [];

  let buf: WebGLBuffer | null = null, loc = {} as Uniforms;
  if (gl) ({ buf, loc } = setupProgram(gl, SEED, P));

  function resize() {
    const w = innerWidth, h = cv.clientHeight || innerHeight, dpr = Math.min(devicePixelRatio || 1, 2);
    if (w === W && h === H && dpr === DPR && cv.width) return;
    W = w; H = h; DPR = dpr;
    cv.width = W * DPR; cv.height = H * DPR;
    if (gl) gl.viewport(0, 0, cv.width, cv.height);
    $$('.stage').forEach((s) => { const r = s.getBoundingClientRect(); s.style.setProperty('--u', Math.min(r.width, r.height) * .42 + 'px'); });
  }

  function frame(now: number) {
    requestAnimationFrame(frame);
    if (!gl) return;
    q.frame(now);
    const n = q.count(), t = RM ? 0 : now / 1000, sh = SH[mode], m = MODES[wiped || !sh ? 'dust' : mode];
    let cx = W * .5, cy = H * .5, unit = Math.min(W, H) * .4, has = false;
    if (stageEl) { const r = stageEl.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2; unit = Math.min(r.width, r.height) * .42; has = true; }
    const narrow = W < 900;
    yaw += ((tilt ? tilt.x * .55 : ((mx < 0 ? W / 2 : mx) - cx) / W * 1.1) - yaw) * .05; pitch += ((tilt ? tilt.y * .25 : ((my < 0 ? H / 2 : my) - cy) / H * .5) - pitch) * .05;
    if (narrow) cv.style.clipPath = clipFor(has ? stageEl!.getBoundingClientRect() : null, W, H);
    const cyw = Math.cos(yaw), syw = Math.sin(yaw);
    if (RM) { zoom = zoomT; ringR = ringT; } else { zoom += (zoomT - zoom) * .04; ringR += (ringT - ringR) * .05; }
    const fillN = has && sh ? Math.floor(n * m.fill * (mode === 'figure' ? reveal : 1)) : 0;
    const R2 = 120 * 120, kind = m.kind;
    for (let i = 0; i < n; i++) {
      const j = 2 * i, o = 3 * i; let tx: number, ty: number, tele = false;
      if (sh && i < fillN) {
        if (kind === 1) { const x = sh[o], y = sh[o + 1], z = sh[o + 2]; tx = cx + (x * cyw + z * syw) * unit; ty = cy - (y - z * pitch * .5) * unit; }
        else if (kind === 2) { tx = cx + sh[o] * unit * zoom; ty = cy - sh[o + 1] * unit * zoom; }
        else {
          const nd = nodes[sh[o]], ty_ = sh[o + 2];
          if (ty_ < .14) { tx = cx + OFF[j] * unit * .07; ty = cy + OFF[j + 1] * unit * .07; }
          else if (ty_ < .4) { tx = cx + (nd.x + OFF[j] * .05) * unit; ty = cy - (nd.y + OFF[j + 1] * .05) * unit; }
          else {
            const u = (sh[o + 1] + t * .09 * (.5 + SEED[i])) % 1; if (u < LASTU[i]) tele = true; LASTU[i] = u;
            const w = Math.sin(u * 3.1416) * OFF[j] * .09;
            tx = cx + (nd.x * u - nd.y * w) * unit; ty = cy - (nd.y * u + nd.x * w) * unit;
          }
        }
      } else {
        tx = DUST[j] * W; const yy = (DUST[j + 1] + t * .006 * (.4 + SEED[i])) % 1; ty = yy * H * 1.1 - H * .05;
        if (Math.abs(ty - P[j + 1]) > H * .8) tele = true;
      }
      if (RM || tele) { P[j] = tx; P[j + 1] = ty; V[j] = V[j + 1] = 0; continue; }
      let vx = V[j] + (tx - P[j]) * K[i], vy = V[j + 1] + (ty - P[j + 1]) * K[i];
      const dx = P[j] - mx, dy = P[j + 1] - my, d2 = dx * dx + dy * dy;
      if (d2 < R2 && d2 > 1) { const f = (1 - d2 / R2) * 1.7 / Math.sqrt(d2); vx += dx * f; vy += dy * f; }
      vx += Math.sin(t * 1.3 + SEED[i] * 50) * .03; vy += Math.cos(t * 1.1 + SEED[i] * 70) * .03;
      V[j] = vx *= .84; V[j + 1] = vy *= .84; P[j] += vx; P[j + 1] += vy;
    }
    alphaNow += (m.alpha * (narrow && has ? (light > .5 ? .3 : .5) : 1) - alphaNow) * .06;
    light += ((document.documentElement.classList.contains('light') ? 1 : 0) - light) * .06;
    const mapOn = mode === 'map' && has && !!sh;
    if (mapOn) onRing(ringR * unit * 2);
    gl.blendFunc(gl.ONE, light > .5 ? gl.ONE_MINUS_SRC_ALPHA : gl.ONE);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, P);
    gl.uniform2f(loc.u_res, W, H); gl.uniform1f(loc.u_time, t); gl.uniform1f(loc.u_ft, t % 600); gl.uniform1f(loc.u_dpr, DPR); gl.uniform1f(loc.u_size, m.size);
    gl.uniform1f(loc.u_alpha, alphaNow * (light > .5 ? (m.kind ? 1.5 : .5) : 1)); gl.uniform1f(loc.u_light, light);
    gl.uniform4f(loc.u_ring, cx, cy, ringR * unit, mapOn && !wiped ? 1 : 0);
    gl.drawArrays(gl.POINTS, 0, n);
  }

  return {
    setMode(next, stage) { mode = next; stageEl = stage; },
    setReveal(v) { reveal = v; },
    setMap(ring, z) { ringT = ring; zoomT = z; },
    setPointer(x, y) { mx = x; my = y; },
    setTilt(x, y) { tilt = { x, y }; },
    setNodes(next) { nodes = next.slice(); if (nodes.length) SH.diffuse = genDiffuse(mulberry(5), N, nodes.length); else delete SH.diffuse; },
    setSeed(seed) { SH.print = genPrint(mulberry(seed), N, seed); SH.map = genMap(mulberry(seed ^ 99), N); },
    puff(s = 12) { if (RM) return; for (let i = 0; i < N * 2; i++) V[i] += (Math.random() - .5) * s; },
    wipe() { wiped = true; },
    resize,
    start() { addEventListener('resize', resize); resize(); requestAnimationFrame(frame); },
  };
}

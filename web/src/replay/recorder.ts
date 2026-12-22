import { esc } from '../dom';

/** [ms since start, pointer x 0..1, pointer y in the document 0..1, scroll top 0..1] */
export type Point = [number, number, number, number];
export interface Mark { t: number; type: 'pause' | 'up' | 'away' | 'copy'; text: string }

export interface Recorder {
  readonly pts: Point[];
  readonly marks: Mark[];
  readonly t0: number;
  idleMs(): number;
  pointer(): { x: number; y: number };
  pause(): void;
  wipe(): void;
}

interface Hooks {
  secs: HTMLElement[];
  onPointer(x: number, y: number): void;
  onMark(): void;
  onResume(): void;
  onAway(seconds: number): void;
}

/**
 * Records the visit: pointer, scroll, pauses, tab switches and how much was copied.
 * It lives in two arrays in this tab's memory. Nothing here is stored or sent.
 */
export function createRecorder(hooks: Hooks): Recorder {
  const t0 = performance.now(), pts: Point[] = [], marks: Mark[] = [];
  let mx = -999, my = -999, lastMove = t0, lastRec = 0, lastY = scrollY, upFrom = 0, paused = false, hiddenAt = 0;
  const docH = () => document.documentElement.scrollHeight;
  const secAt = (y: number) => { let n = hooks.secs[0].dataset.name; for (const s of hooks.secs) if (s.offsetTop <= y) n = s.dataset.name; return n; };
  const rec = (now: number) => {
    if (now - lastRec < 40) return;
    lastRec = now; pts.push([now - t0, mx / innerWidth, (my + scrollY) / docH(), scrollY / docH()]);
    if (pts.length > 6000) pts.shift();
  };
  const mark = (type: Mark['type'], text: string) => {
    marks.push({ t: performance.now() - t0, type, text });
    if (marks.length > 40) marks.shift();
    hooks.onMark();
  };

  addEventListener('pointermove', (e) => {
    const now = performance.now(); mx = e.clientX; my = e.clientY; hooks.onPointer(mx, my);
    if (paused) { paused = false; mark('pause', `hesitated <b>${((now - lastMove) / 1000).toFixed(1)} s</b> on “${esc(secAt(scrollY + my))}”`); hooks.onResume(); }
    lastMove = now; rec(now);
  }, { passive: true });
  const touch = matchMedia('(pointer:coarse)');
  addEventListener('scroll', () => {
    const now = performance.now();
    rec(now);
    if (touch.matches) {
      if (paused) { paused = false; mark('pause', `paused scrolling <b>${((now - lastMove) / 1000).toFixed(1)} s</b> on “${esc(secAt(scrollY + innerHeight / 2))}”`); hooks.onResume(); }
      lastMove = now;
    }
    if (scrollY > lastY) upFrom = scrollY;
    else if (upFrom - scrollY > innerHeight * .6) { mark('up', `scrolled back up to “${esc(secAt(scrollY + innerHeight / 2))}”`); upFrom = scrollY; }
    lastY = scrollY;
  }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = performance.now(); return; }
    if (!hiddenAt) return;
    const s = (performance.now() - hiddenAt) / 1000;
    if (s > 1.5) { mark('away', `left the tab for <b>${s.toFixed(0)} s</b>`); hooks.onAway(s); }
    lastMove = performance.now();
  });
  // Only the length of a copy is kept, never the text.
  document.addEventListener('copy', () => mark('copy', `copied <b>${String(getSelection()).length} characters</b>`));

  return {
    pts, marks, t0,
    idleMs: () => performance.now() - lastMove,
    pointer: () => ({ x: mx, y: my }),
    pause() { paused = true; },
    wipe() { pts.length = 0; marks.length = 0; },
  };
}

import { isMode, type Particles } from '../particles';

/** Follows which section sits at the middle of the screen, and switches the particles, the theme and the rail with it. */
export function createTracker(
  secs: HTMLElement[], particles: Particles, dwell: Record<string, number>,
  onActive: (sec: HTMLElement) => void, onEnter: (id: string) => void,
): { start(): void } {
  const seen = new Set<string>();
  let active: HTMLElement | null = null;
  function track() {
    const mid = innerHeight * .5; let cur = secs[0];
    for (const s of secs) { const r = s.getBoundingClientRect(); if (r.top <= mid && r.bottom > mid) cur = s; }
    if (secs[secs.length - 1].getBoundingClientRect().bottom <= mid) cur = secs[secs.length - 1];
    if (cur === active) return;
    active = cur;
    const mode = isMode(cur.dataset.mode) ? cur.dataset.mode : 'dust';
    particles.setMode(mode, cur.querySelector<HTMLElement>('.stage'));
    document.documentElement.classList.toggle('light', 'light' in cur.dataset);
    onActive(cur);
    particles.puff(mode === 'diffuse' ? 26 : 12);
    if (!seen.has(cur.id)) { seen.add(cur.id); onEnter(cur.id); }
  }
  return {
    start() {
      addEventListener('scroll', track, { passive: true });
      setInterval(() => {
        const name = active?.dataset.name;
        if (name && !document.hidden) dwell[name] = (dwell[name] || 0) + .5;
      }, 500);
      track();
    },
  };
}

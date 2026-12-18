import type { RrEvent } from './rr';

/** One line under the miniature. `bold` is the number or place; the rest is plain words. */
export interface Moment { t: number; lead: string; bold: string; tail: string }

const FULL = 2, INCR = 3, META = 4, CUSTOM = 5;
const MOVE = 1, INTERACTION = 2, SCROLL = 3, RESIZE = 4, TOUCH_MOVE = 6;
const CLICK = 2;
const PAUSE_MS = 2500;

export interface MomentOptions {
  touch: boolean;
  /** The section name at a height in the page, or null. */
  sectionAt(docY: number): string | null;
}

const place = (name: string | null) => (name ? `“${name}”` : '');

/**
 * Reads the labelled moments out of a recording: pauses, scrolling back up, taps, tab switches and copies.
 * Touch devices get touch words. A pause is any 2.5 s with no pointer, scroll or tap.
 */
export function momentsOf(events: RrEvent[], { touch, sectionAt }: MomentOptions): Moment[] {
  const out: Moment[] = [];
  if (!events.length) return out;
  const t0 = events[0].timestamp;
  let docId = -1, vh = 800, y = 0, peak = 0, py = -1, last = t0;
  const activity = (ts: number) => {
    const gap = ts - last;
    if (gap >= PAUSE_MS && last > t0) {
      const at = py >= 0 ? sectionAt(y + py) : sectionAt(y + vh / 2);
      out.push({ t: last - t0, lead: touch ? 'paused' : 'hesitated', bold: `${(gap / 1000).toFixed(1)} s`, tail: at ? ` on ${place(at)}` : '' });
    }
    last = ts;
  };
  for (const e of events) {
    if (e.type === FULL) { docId = e.data?.node?.id ?? docId; last = e.timestamp; continue; }
    if (e.type === META) { vh = e.data?.height ?? vh; continue; }
    if (e.type === CUSTOM) {
      const d = e.data;
      if (d?.tag === 'away') out.push({ t: e.timestamp - t0, lead: 'left the tab for', bold: `${Math.round(d.payload.s)} s`, tail: '' });
      else if (d?.tag === 'copy') out.push({ t: e.timestamp - t0, lead: 'copied', bold: `${d.payload.n} characters`, tail: '' });
      if (d?.tag === 'away') last = e.timestamp;
      continue;
    }
    if (e.type !== INCR) continue;
    const { source } = e.data;
    if (source === RESIZE) { vh = e.data.height ?? vh; continue; }
    if (source === MOVE || source === TOUCH_MOVE) {
      const ps = e.data.positions ?? [];
      const p = ps[ps.length - 1];
      if (p) { py = p.y; activity(e.timestamp + (p.timeOffset ?? 0)); }
      continue;
    }
    if (source === INTERACTION) {
      const k = e.data.type;
      if (typeof e.data.y === 'number') py = e.data.y;
      activity(e.timestamp);
      if (touch && k === CLICK) {
        out.push({ t: e.timestamp - t0, lead: 'tapped', bold: '', tail: place(sectionAt(y + py)) });
      }
      continue;
    }
    if (source === SCROLL && e.data.id === docId) {
      activity(e.timestamp);
      const next = e.data.y as number;
      if (next > y) peak = Math.max(peak, next);
      else if (peak - next > vh * 0.6) {
        out.push({ t: e.timestamp - t0, lead: touch ? 'swiped back up to' : 'scrolled back up to', bold: '', tail: place(sectionAt(next + vh / 2)) });
        peak = next;
      }
      y = next;
    }
  }
  return out;
}

import { record } from '@rrweb/record';

/** An rrweb event, as far as this page reads it. */
export interface RrEvent { type: number; timestamp: number; data: any }

export interface Rr {
  /** The recording so far, oldest first. A copy. */
  events(): RrEvent[];
  /** Drops the whole buffer and starts a new one from the page as it is now. */
  wipe(): void;
  size(): number;
}

const META = 4;
const SEGMENTS = 3;
const SEGMENT_EVENTS = 2500;

/** What the recording leaves out: the replay, the particle canvas, and every typed or entered character. */
export const RECORD_OPTIONS = {
  maskAllInputs: true,
  maskTextSelector: '#masked, #secret',
  blockSelector: '#mini, #gl',
  recordCanvas: false,
  collectFonts: false,
  inlineImages: false,
  checkoutEveryNth: SEGMENT_EVENTS,
  sampling: { mousemove: 50, scroll: 100, input: 'last' as const },
};

let current: Rr | null = null;

/** The one recording of this page load. It starts at page load and lives in this array, nowhere else. */
export function rr(): Rr | null { return current; }

/**
 * Records the page with rrweb into memory. The buffer is cut into segments that each start from a full
 * snapshot, and only the last 3 are kept, so a long visit can't grow it without bound.
 */
export function startRr(): Rr {
  if (current) return current;
  const segments: RrEvent[][] = [];
  const push = (e: RrEvent) => {
    if (e.type === META || !segments.length) { segments.push([]); if (segments.length > SEGMENTS) segments.shift(); }
    segments[segments.length - 1].push(e);
  };
  const note = (tag: string, payload: Record<string, number>) => record.addCustomEvent(tag, payload);
  record({ ...RECORD_OPTIONS, emit: (e) => push(e as unknown as RrEvent) });
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    const s = hiddenAt ? (Date.now() - hiddenAt) / 1000 : 0;
    hiddenAt = 0;
    if (s > 1.5) note('away', { s });
  });
  document.addEventListener('copy', () => note('copy', { n: String(getSelection()).length }));
  current = {
    events: () => segments.flat(),
    size: () => segments.reduce((n, s) => n + s.length, 0),
    wipe() { segments.length = 0; record.takeFullSnapshot(true); },
  };
  return current;
}

import { REGIONS, timingUrl, type Region } from './regions';

export interface Timing {
  region: Region;
  /** The faster of the 2nd and 3rd request, in milliseconds, as the browser's clock gave it. */
  ms: number;
  /**
   * The longest that round trip can really have taken: ms plus the step of the browser's clock.
   * Browsers round their clock so pages can't use it to fingerprint: to 0.1 ms, 1 ms, or 100 ms with the strictest
   * settings. A rounded clock can report a round trip as shorter than it was, and a time that is too short draws
   * a circle that is too small. The distance is worked out from this number, never from ms.
   */
  atMostMs: number;
}

export interface ProbeDeps {
  /** Resolves with the HTTP status. Rejects when the request fails or takes too long. */
  get(url: string): Promise<number>;
  now(): number;
}

/**
 * The requests carry nothing: no body, no query, no cookie, no referrer. The answer is an empty 204.
 * The times they take stay in this tab.
 */
const browser: ProbeDeps = {
  get: async (url) => (await fetch(url, {
    credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(4000),
  })).status,
  now: () => performance.now(),
};

/**
 * 3 requests, one after the other. The 1st pays for the lookup and the handshake, so it's dropped.
 * The smaller of the other 2 is kept: delay only ever adds, so the minimum is the closest to the wire.
 * Null when the 1st fails, or when neither of the other 2 comes back as a 204.
 */
export async function timeOne(url: string, deps: ProbeDeps, stamps: number[] = []): Promise<number | null> {
  const now = () => { const t = deps.now(); stamps.push(t); return t; };
  const kept: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t = now();
    let ok = false;
    try { ok = (await deps.get(url)) === 204; } catch { ok = false; }
    if (i === 0) { if (!ok) return null; continue; }
    if (ok) kept.push(now() - t);
  }
  return kept.length ? Math.min(...kept) : null;
}

/**
 * The most the clock's step can be, read off the clock itself: every reading is a whole number of steps, so the
 * smallest gap between 2 different readings is at least 1 step. It can be more than 1, which only loosens the
 * circle. With fewer than 2 different readings there is nothing to go on, and the answer is Infinity.
 */
export function clockStepMs(stamps: number[]): number {
  const sorted = [...stamps].sort((a, b) => a - b);
  let step = Infinity;
  for (let i = 1; i < sorted.length; i++) { const gap = sorted[i] - sorted[i - 1]; if (gap > 0 && gap < step) step = gap; }
  return step;
}

/** Times every mapped region at once. A region that fails is left out. */
export async function timeRegions(hostname: string, deps: ProbeDeps = browser, regions: Region[] = REGIONS): Promise<Timing[]> {
  const stamps: number[] = [];
  const all = await Promise.all(regions.filter((r) => r.mapped).map(async (region) => ({ region, ms: await timeOne(timingUrl(region, hostname), deps, stamps) })));
  const step = clockStepMs(stamps);
  // A time of 0 is a real answer on a coarse clock: the round trip took less than 1 step. It still counts.
  return all.flatMap((t) => (t.ms != null && t.ms >= 0 && Number.isFinite(step) ? [{ region: t.region, ms: t.ms, atMostMs: t.ms + step }] : []));
}

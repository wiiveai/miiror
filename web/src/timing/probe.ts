import { REGIONS, timingUrl, type Region } from './regions';

export interface Timing {
  region: Region;
  /** The faster of the 2nd and 3rd request, in milliseconds. */
  ms: number;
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
export async function timeOne(url: string, deps: ProbeDeps): Promise<number | null> {
  const kept: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t = deps.now();
    let ok = false;
    try { ok = (await deps.get(url)) === 204; } catch { ok = false; }
    if (i === 0) { if (!ok) return null; continue; }
    if (ok) kept.push(deps.now() - t);
  }
  return kept.length ? Math.min(...kept) : null;
}

/** Times every mapped region at once. A region that fails is left out. */
export async function timeRegions(hostname: string, deps: ProbeDeps = browser, regions: Region[] = REGIONS): Promise<Timing[]> {
  const all = await Promise.all(regions.filter((r) => r.mapped).map(async (region) => ({ region, ms: await timeOne(timingUrl(region, hostname), deps) })));
  return all.filter((t): t is Timing => t.ms != null && t.ms > 0);
}

import { parseReadout } from './parse';
import type { Readout } from './types.gen';

export interface ReadoutResult {
  readout: Readout | null;
  /** Milliseconds after navigation start when the answer arrived. */
  at: number;
}

/**
 * The page's one request. It carries nothing the visitor generated: no body, no query, no cookie.
 * With no edge, or a slow one, the page carries on and hides every row that needs it.
 */
export async function fetchReadout(timeoutMs = 2500): Promise<ReadoutResult> {
  let readout: Readout | null = null;
  try {
    const res = await fetch('/api/readout', {
      credentials: 'omit',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) readout = parseReadout(await res.json());
  } catch {
    readout = null;
  }
  return { readout, at: performance.now() };
}

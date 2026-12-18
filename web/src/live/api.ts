import { parseReadout } from '../readout/parse';
import type { Readout } from '../readout/types.gen';

/**
 * Every call the page makes after the readout, in one file. tests/hosts.test.ts reads this file
 * and fails on any call that isn't listed here. Nothing the visitor generated goes out:
 * no body, no query, no cookie. What comes back stays in memory, on the page.
 */

export type Route = NonNullable<Readout['route']>;
export type Hop = NonNullable<Route['hops']>[number];
export interface Resolver { provider?: string; resolverMasked?: string }

/** The daily totals the edge keeps. The name in the path is the whole message. */
export type CountEvent = 'visit' | 'shared' | 'section07' | 'share' | 'wiive';

const TOKEN = /^[0-9a-f]{40}$/;
const GET: RequestInit = { credentials: 'omit', cache: 'no-store', headers: { Accept: 'application/json' } };
const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' && v.length <= 80 ? v : undefined);

/** A one-time label is 40 hex characters. Anything else is never put in a host name or a path. */
export const isToken = (token: unknown): token is string => typeof token === 'string' && TOKEN.test(token);

/**
 * Asks for the one-time name, so the visitor's resolver has to look it up at our DNS server.
 * The answer is an empty 204 and is never read.
 */
export async function askOneTimeName(token: string): Promise<void> {
  if (!isToken(token)) return;
  // The lookup is what matters and it happens first. A name that never answers must not hold the DNS line back.
  try {
    await fetch(`https://${token}.d.${location.hostname}/x`, { mode: 'no-cors', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(4000) });
  } catch { /* no answer, a refused certificate or a timeout: the edge is asked anyway */ }
}

/** Which resolver came asking. 204 means not yet (the edge already waited 3 s), so ask again, 3 times at most. */
export async function fetchResolver(token: string, retries = 3): Promise<Resolver | null> {
  if (!isToken(token)) return null;
  try {
    for (let i = 0; i <= retries; i++) {
      const res = await fetch(`/api/dns/${token}`, { ...GET, signal: AbortSignal.timeout(5000) });
      if (res.status === 204) continue;
      if (res.status !== 200) return null;
      const body = (await res.json()) as Record<string, unknown> | null;
      if (typeof body !== 'object' || body === null) return null;
      return { provider: text(body.provider), resolverMasked: text(body.resolverMasked) };
    }
  } catch { /* no answer: the line stays hidden */ }
  return null;
}

/** The hops from the edge to the visitor. Null on 429, 503, a network error, or a body off the contract. Never retried. */
export async function fetchTrace(): Promise<Route | null> {
  try {
    const res = await fetch('/api/trace', { ...GET, signal: AbortSignal.timeout(6000) });
    if (res.status !== 200) return null;
    return parseReadout(await res.json())?.route ?? null;
  } catch {
    return null;
  }
}

const sent = new Set<CountEvent>();

/** Adds 1 to today's total for this event, once per page load. The flag lives in memory only. */
export function count(event: CountEvent): void {
  if (sent.has(event)) return;
  sent.add(event);
  try { navigator.sendBeacon(`/api/count/${event}`); } catch { /* no beacon in this browser: nothing is counted */ }
}

/**
 * The opt-in rarity count. This is the one place the page sends anything about the visitor, and it runs
 * only from the button's click handler in optin.ts. What goes out is `{ salt, hash }`, where hash is
 * SHA-256(salt + ":" + device ID), and nothing else: no cookie, no query, none of the signals.
 * The edge keeps a count per hash until the salt rotates, then deletes them all (contract: `rarity`).
 */
export interface Counted { same: number; total: number }
export type CountResult = Counted | 'stale' | 'failed';

const SALT = /^[0-9a-f]{32}$/;
export const validSalt = (salt: unknown): salt is string => typeof salt === 'string' && SALT.test(salt);

type Digest = (algorithm: string, data: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>;

/** Lowercase hex SHA-256 of `salt:id`. The ID goes in as its 12 hex digits, without the dots it's printed with. */
export async function saltedHash(salt: string, id: string, digest: Digest = (a, d) => crypto.subtle.digest(a, d)): Promise<string> {
  const text = `${salt}:${id.replace(/[^0-9A-Fa-f]/g, '').toUpperCase()}`;
  const sum = new Uint8Array(await digest('SHA-256', new TextEncoder().encode(text)));
  return [...sum].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The body of the one POST. Built here so a test can hold it to exactly 2 fields. */
export const countBody = (salt: string, hash: string): string => JSON.stringify({ salt, hash });

const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1;

/** Sends the salted hash and returns the 2 counts. 'stale' when the salt rotated (409), 'failed' for anything else. */
export async function sendCount(salt: string, id: string, timeoutMs = 4000): Promise<CountResult> {
  try {
    if (!validSalt(salt)) return 'failed';
    const res = await fetch('/api/rarity', {
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: countBody(salt, await saltedHash(salt, id)),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 409) return 'stale';
    if (!res.ok) return 'failed';
    const { same, total } = await res.json() as Partial<Counted>;
    return whole(same) && whole(total) && same <= total ? { same, total } : 'failed';
  } catch { return 'failed'; }
}

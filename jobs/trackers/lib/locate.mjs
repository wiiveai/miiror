// Step 2: resolves each tracker domain, looks the address up in the location database, and adds
// "servers" to every company. The resolver and the database are passed in, so tests stub both.

const placeKey = p => [p.city || '', p.region || '', p.country || ''].join('|');

/** Runs fn over items, at most `limit` at once. */
async function pool(items, limit, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

/**
 * resolve(host) -> Promise<string[]> of addresses (may throw). lookup(address) -> { city?, region?, country?, countryName? } or null.
 * Returns Map<domain, place[]>. A domain that does not resolve, or an address the database does not know, gives [].
 */
export async function locateDomains(domains, { resolve, lookup, concurrency = 24 }) {
  const out = new Map();
  await pool([...new Set(domains)], concurrency, async domain => {
    let addrs = [];
    // Tracker lists name the registrable domain. Many answer only on www.
    for (const host of [domain, `www.${domain}`]) {
      addrs = await resolve(host).catch(() => []);
      if (addrs.length) break;
    }
    const places = new Map();
    for (const a of addrs) {
      const p = lookup(a);
      if (p && p.country) places.set(placeKey(p), p);
    }
    out.set(domain, [...places.values()]);
  });
  return out;
}

/** Adds servers: [{city, region, country, countryName}] to each company, most domains first. Mutates and returns the file. */
export function addServers(file, placesByDomain, maxServers = 5) {
  for (const c of file.companies) {
    const count = new Map();
    for (const d of c.domains) for (const p of placesByDomain.get(d) || []) {
      const k = placeKey(p);
      if (!count.has(k)) count.set(k, { p, n: 0 });
      count.get(k).n++;
    }
    const servers = [...count.entries()]
      .sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0]))
      .slice(0, maxServers)
      .map(([, { p }]) => {
        const s = {};
        for (const k of ['city', 'region', 'country', 'countryName']) if (p[k]) s[k] = p[k];
        return s;
      });
    if (servers.length) c.servers = servers; else delete c.servers; // no answer: hidden, not guessed
  }
  return file;
}

/** Turns one record from a MaxMind-format city database into a place. */
export function placeFromRecord(rec) {
  if (!rec) return null;
  const name = o => o?.names?.en;
  const p = {
    city: name(rec.city),
    region: name(rec.subdivisions?.[0]),
    country: rec.country?.iso_code,
    countryName: name(rec.country),
  };
  return p.country ? p : null;
}

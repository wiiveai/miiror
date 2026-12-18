#!/usr/bin/env node
// Step 2. Resolves every tracker domain in data/trackers, finds each server address in the location
// database the edge uses, and writes city and country per company into the same files.
import { Resolver } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyFile } from './lib/download.mjs';
import { args, readJson, siteFiles, writeJson } from './lib/io.mjs';
import { addServers, locateDomains, placeFromRecord } from './lib/locate.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

/** Exported for the tests: resolve, lookup and geo are passed in. */
export async function locateSnapshot(out, { resolve: res, lookup, geo, maxServers = 5, concurrency, now = new Date() }) {
  const paths = await siteFiles(out);
  const files = new Map();
  const domains = new Set();
  for (const p of paths) {
    const f = await readJson(join(out, p));
    files.set(p, f);
    for (const c of f.companies) c.domains.forEach(d => domains.add(d));
  }
  const top = await readJson(join(out, '_top.json'));
  for (const f of Object.values(top)) for (const c of f.companies) c.domains.forEach(d => domains.add(d));

  const places = await locateDomains(domains, { resolve: res, lookup, concurrency });
  for (const [p, f] of files) await writeJson(join(out, p), addServers(f, places, maxServers));
  for (const f of Object.values(top)) addServers(f, places, maxServers);
  await writeJson(join(out, '_top.json'), top);

  const located = [...places.values()].filter(v => v.length).length;
  const meta = await readJson(join(out, '_meta.json'));
  meta.geo = {
    ...geo,
    resolvedAt: now.toISOString(),
    domains: domains.size,
    domainsLocated: located,
    note: "Looked up from the build machine. Big networks answer from the nearest site, so yours may be closer to you.",
  };
  await writeJson(join(out, '_meta.json'), meta);
  return meta.geo;
}

async function main() {
  const o = args(process.argv.slice(2), {
    out: join(root, 'data/trackers'),
    mmdb: process.env.MIIROR_GEO_MMDB || '',
    'mmdb-sha256': process.env.MIIROR_GEO_MMDB_SHA256 || '',
    dns: '',
    config: join(here, 'config.json'),
  });
  if (!o.mmdb) throw new Error('pass --mmdb <file> or set MIIROR_GEO_MMDB: the location database the edge uses');
  if (!o['mmdb-sha256']) throw new Error('pass --mmdb-sha256 <hex> or set MIIROR_GEO_MMDB_SHA256: the pinned SHA-256 of that database');
  // The database is a download too. It is checked against its pin before the parser sees it.
  const mmdbSha = await verifyFile(o.mmdb, o['mmdb-sha256'], 'location database');
  const cfg = await readJson(o.config);
  const { Reader } = await import('mmdb-lib');
  const reader = new Reader(await readFile(o.mmdb));
  const md = reader.metadata;
  const built = new Date(md.buildEpoch).toISOString().slice(0, 10);

  const r = new Resolver({ timeout: 3000, tries: 2 });
  if (o.dns) r.setServers(o.dns.split(','));
  const geo = await locateSnapshot(o.out, {
    resolve: host => r.resolve4(host).catch(() => r.resolve6(host)),
    lookup: ip => placeFromRecord(reader.get(ip)),
    geo: { source: `${md.databaseType} ${built}`, sha256: mmdbSha },
    maxServers: cfg.maxServers,
  });
  console.error(`located ${geo.domainsLocated} of ${geo.domains} tracker domains with ${geo.source}`);
  if (!geo.domainsLocated) throw new Error('no tracker domain resolved: check DNS on this machine');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}

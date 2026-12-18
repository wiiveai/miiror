#!/usr/bin/env node
// Step 1. Downloads the pinned dataset and writes data/trackers/<first-2-chars>/<site-domain>.json,
// _top.json, _sites.json and _meta.json. See README.md.
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCsvAll } from './lib/csv.mjs';
import { fetchPinned, sha256 } from './lib/download.mjs';
import { args, readJson, writeJson } from './lib/io.mjs';
import { buildSnapshot } from './lib/snapshot.mjs';
import { readDump } from './lib/sqldump.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

/** Reads the four source files and returns the snapshot. Exported for the tests. */
export async function buildFrom({ sites, sitesTrackers, trackers, names }, cfg, now) {
  const signalCols = Object.values(cfg.signals).map(s => s.column);
  return buildSnapshot({
    sites: await readCsvAll(sites, ['site', 'category', 'popularity']),
    siteTrackers: await readCsvAll(sitesTrackers, ['site', 'tracker', 'site_proportion']),
    trackerStats: await readCsvAll(trackers, ['tracker', ...signalCols]),
    db: readDump(await readFile(names, 'utf8'), ['categories', 'companies', 'trackers', 'tracker_domains']),
    cfg,
    now,
  });
}

/** The absolute path for one output file. Throws when the relative path would land outside `out`. */
export function insideOut(out, path) {
  const base = resolve(out);
  const full = resolve(base, path);
  if (path.includes('\0') || !full.startsWith(base + sep)) throw new Error(`refusing to write outside ${base}: ${JSON.stringify(path)}`);
  return full;
}

export async function writeSnapshot(files, out) {
  // Check every path before anything is deleted or written.
  const targets = [...files].map(([path, value]) => [insideOut(out, path), value]);
  // The directory is replaced whole. Only replace one that is empty, absent, or an earlier snapshot.
  const there = await readdir(out).catch(() => []);
  if (there.length && !there.includes('_meta.json')) throw new Error(`${out} is not empty and is not a tracker snapshot (no _meta.json). Refusing to delete it.`);
  await rm(out, { recursive: true, force: true });
  for (const [full, value] of targets) await writeJson(full, value);
}

async function main() {
  const o = args(process.argv.slice(2), {
    out: join(root, 'data/trackers'),
    cache: join(root, '.cache/trackers'),
    config: join(here, 'config.json'),
    'write-pins': false,
  });
  const cfg = await readJson(o.config);
  const { source, names } = cfg;
  const log = m => console.error(m);
  const paths = {};
  for (const [key, f] of Object.entries(source.files)) {
    const path = f.path.replace('{version}', source.version).replace('{region}', source.region);
    paths[key] = await fetchPinned(`${source.baseUrl}/${path}`, join(o.cache, path), f.sha256, { log, unpinned: o['write-pins'] });
    if (o['write-pins']) f.sha256 = await sha256(paths[key]);
  }
  paths.names = await fetchPinned(names.url, join(o.cache, `names-${names.commit}.sql`), names.sha256, { log });
  if (o['write-pins']) {
    await writeFile(o.config, JSON.stringify(cfg, null, 2) + '\n');
    log(`pinned ${source.version} in ${o.config}`);
  }
  const { files, meta } = await buildFrom(paths, cfg);
  await writeSnapshot(files, o.out);
  log(`wrote ${meta.sites} sites, ${meta.companies} companies to ${o.out}`);
  log(`named ${meta.trackerRows.named} of ${meta.trackerRows.seen} tracker rows`);
  log(meta.line);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}

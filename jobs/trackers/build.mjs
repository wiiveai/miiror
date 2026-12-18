#!/usr/bin/env node
// Step 1. Downloads the pinned dataset and writes data/trackers/<first-2-chars>/<site-domain>.json,
// _top.json, _sites.json and _meta.json. See README.md.
import { readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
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

export async function writeSnapshot(files, out) {
  await rm(out, { recursive: true, force: true });
  for (const [path, value] of files) await writeJson(join(out, path), value);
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
    paths[key] = await fetchPinned(`${source.baseUrl}/${path}`, join(o.cache, path), o['write-pins'] ? null : f.sha256, { log });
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

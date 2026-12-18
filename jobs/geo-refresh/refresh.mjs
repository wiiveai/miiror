#!/usr/bin/env node
// Downloads this month's DB-IP Lite databases and the Tor, relay and datacenter lists, checks each one,
// and writes the 5 files edge/geo reads plus _meta.json, which carries the day and every file's SHA-256. See README.md.
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { get, openDatabase, sha256 } from './lib/download.mjs';
import { listFile, parseSource } from './lib/ranges.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function previousMonth(month) {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}

/** Both databases for one month, or null when that month is not published yet. */
async function databases(cfg, month, fetch) {
  const out = [];
  for (const spec of cfg.databases.files) {
    const url = spec.url.replace('{month}', month);
    const gz = await get(url, { fetch, maxBytes: cfg.databases.maxBytes, missingOk: true });
    if (gz === null) return null;
    out.push({ spec, url, ...openDatabase(gz, spec, cfg.databases.maxBytes) });
  }
  return out;
}

/**
 * Builds every output file in memory and returns them with the meta document. Nothing is written here,
 * so a source that fails leaves the last good output alone. `month` is YYYY-MM. When it is the current
 * month and DB-IP has not published it yet, the month before is used.
 */
export async function build(cfg, { fetch = globalThis.fetch, now = new Date(), month, log = () => {} } = {}) {
  const date = now.toISOString().slice(0, 10);
  const wanted = month ?? date.slice(0, 7);
  if (!MONTH.test(wanted)) throw new Error(`--month must look like 2026-12, got ${JSON.stringify(wanted)}`);

  let used = wanted;
  let dbs = await databases(cfg, used, fetch);
  if (dbs === null && month === undefined) {
    used = previousMonth(wanted);
    log(`${wanted} is not published yet, using ${used}`);
    dbs = await databases(cfg, used, fetch);
  }
  if (dbs === null) throw new Error(`DB-IP has no files for ${used}`);

  const files = new Map();
  const meta = {
    generated: date,
    month: used,
    licence: cfg.databases.licence,
    credit: cfg.databases.credit,
    creditUrl: cfg.databases.creditUrl,
    line: `${cfg.databases.credit}, ${new Date(`${used}-01T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })}`,
    databases: {},
    lists: {},
  };
  for (const db of dbs) {
    files.set(db.spec.file, db.buf);
    meta.databases[db.spec.file] = { url: db.url, type: db.databaseType, built: db.built, nodes: db.nodeCount, bytes: db.buf.length, sha256: sha256(db.buf) };
    log(`ok      ${db.spec.file} ${db.databaseType} built ${db.built}`);
  }
  for (const list of cfg.lists) {
    const parts = [];
    for (const src of list.sources) {
      const body = await get(src.url, { fetch });
      parts.push({ src, entries: parseSource(body.toString('utf8'), src) });
    }
    const { text, count } = listFile(parts, date);
    files.set(list.file, Buffer.from(text));
    meta.lists[list.file] = { entries: count, sha256: sha256(text), sources: parts.map(p => ({ name: p.src.name, url: p.src.url, terms: p.src.terms, entries: p.entries.length })) };
    log(`ok      ${list.file} ${count} entries`);
  }
  files.set('_meta.json', Buffer.from(JSON.stringify(meta, null, 2) + '\n'));
  return { files, meta };
}

/** Writes the files into `out`, each through a temporary name, so a reader never sees half a file. */
export async function write(files, out) {
  for (const name of files.keys()) if (!/^[a-z0-9_-]+(\.[a-z0-9]+)+$/.test(name)) throw new Error(`refusing to write ${JSON.stringify(name)}`);
  // Only write into a folder that is empty, absent, or holds an earlier run.
  const there = await readdir(out).catch(() => []);
  if (there.length && !there.includes('_meta.json')) throw new Error(`${out} is not empty and is not an earlier geo-refresh output (no _meta.json). Refusing to write into it.`);
  await mkdir(out, { recursive: true });
  for (const [name, buf] of files) await writeFile(join(out, `${name}.part`), buf);
  for (const name of files.keys()) await rename(join(out, `${name}.part`), join(out, name));
  for (const f of await readdir(out)) if (!files.has(f)) await rm(join(out, f), { recursive: true, force: true });
}

async function main() {
  const o = { out: join(root, 'data/geo'), config: join(here, 'config.json'), month: undefined };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i].replace(/^--/, '');
    if (!argv[i].startsWith('--') || !(k in o) || argv[i + 1] === undefined) throw new Error(`unknown option ${argv[i]}`);
    o[k] = argv[i + 1];
  }
  const cfg = JSON.parse(await readFile(o.config, 'utf8'));
  const { files, meta } = await build(cfg, { month: o.month, log: m => console.error(m) });
  await write(files, o.out);
  console.error(`wrote   ${files.size} files to ${o.out}`);
  console.log(meta.line);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(`geo-refresh: ${e.message}`); process.exit(1); });
}

import { canInflate, listZip, looksLikeZip, readEntry, ZipTooBig } from './zip';

// Reads "Your activity off Meta technologies" from a Meta export: the zip Meta hands out, or the JSON file inside it.
// Pure: a Blob goes in, a list of businesses comes out. It runs in the worker and in the tests.

export interface Business {
  name: string;
  events: number;
  /** Seconds since 1970, from the events' own timestamps. Null when no event carried one. */
  first: number | null;
  last: number | null;
}

export interface MetaReport {
  ok: true;
  /** The businesses with the most events, at most MAX_LISTED of them. */
  businesses: Business[];
  /** How many businesses the file names. More than `businesses.length` when the list was cut. */
  total: number;
  /** Events across every business in the file, listed or not. */
  events: number;
  first: number | null;
  last: number | null;
}

export type MetaFailCode =
  | 'not-export' // not a zip and not JSON
  | 'wrong-json' // JSON, but not this file
  | 'bad-json' // meant to be JSON, doesn't parse
  | 'bad-zip' // a zip we can't open
  | 'no-entry' // a good zip without the file
  | 'html-export' // the export was asked for as HTML
  | 'too-big' // over a size limit, whatever the file claims about itself
  | 'too-slow' // the page gave up waiting. Set by the page, never by the parser
  | 'no-unzip'; // this browser has no DecompressionStream

export interface MetaFail { ok: false; code: MetaFailCode }
export type MetaResult = MetaReport | MetaFail;

/** The file's name inside the export. Meta renamed it once, so the older name is read too. */
export const EXPECTED = 'your_activity_off_meta_technologies.json';
const ENTRY = /(^|\/)(your_activity_off_meta_technologies|your_off-facebook_activity)\.json$/i;
const ENTRY_HTML = /(^|\/)(your_activity_off_meta_technologies|your_off-facebook_activity)\.html?$/i;

// Limits. The file comes from the visitor's disk, but nothing says Meta wrote it, so every size in it is checked.
// The real file is a few MB. 128 MB of JSON still parses inside a worker's memory on a phone. More is refused.
export const MAX_JSON = 128 * 1024 * 1024;
export const MAX_JSON_MB = MAX_JSON / (1024 * 1024);
/** Rows handed to the page. A file naming a million businesses can't turn into a million table rows. */
export const MAX_LISTED = 1000;
/** Characters of a business name that are kept. */
export const MAX_NAME = 120;
/** Dates after the year 3000 are not dates. */
const MAX_SECONDS = 32_503_680_000;

const fail = (code: MetaFailCode): MetaFail => ({ ok: false, code });

/**
 * Meta writes non-ASCII text as UTF-8 bytes escaped one by one, so "é" arrives as "Ã©".
 * When a string is all single bytes and they decode as UTF-8, that's what it was.
 */
export function fixText(s: string): string {
  let high = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 0xff) return s;
    if (c > 0x7f) high = true;
  }
  if (!high) return s;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(s, (ch) => ch.charCodeAt(0)));
  } catch {
    return s;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Seconds since 1970, or null. Meta writes seconds. A value too large to be seconds is read as milliseconds. */
function seconds(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  const s = v > 1e11 ? Math.floor(v / 1000) : Math.floor(v);
  return s > 0 && s <= MAX_SECONDS ? s : null;
}

/** Turns the parsed JSON into the report, or null when it isn't this file. */
export function summarize(json: unknown): MetaReport | null {
  let list: unknown;
  // A bare list is read only when it has entries to judge it by. "[]" on its own could be any file.
  if (Array.isArray(json)) list = json.length ? json : undefined;
  else if (isObject(json)) list = Object.entries(json).find(([k, v]) => /^off_facebook_activity/.test(k) && Array.isArray(v))?.[1];
  if (!Array.isArray(list)) return null;

  const byName = new Map<string, Business>();
  for (const item of list) {
    if (!isObject(item) || typeof item.name !== 'string' || !Array.isArray(item.events)) continue;
    let name = fixText(item.name).trim();
    if (!name) continue;
    if (name.length > MAX_NAME) name = `${name.slice(0, MAX_NAME)}…`;
    const b = byName.get(name) ?? { name, events: 0, first: null, last: null };
    for (const ev of item.events) {
      b.events++;
      const t = isObject(ev) ? seconds(ev.timestamp) : null;
      if (t === null) continue;
      if (b.first === null || t < b.first) b.first = t;
      if (b.last === null || t > b.last) b.last = t;
    }
    byName.set(name, b);
  }
  if (list.length > 0 && byName.size === 0) return null;

  const all = [...byName.values()].sort((a, b) => b.events - a.events || a.name.localeCompare(b.name));
  // Loops, not Math.min(...list): a spread over a few hundred thousand values overflows the stack.
  let events = 0, first: number | null = null, last: number | null = null;
  for (const b of all) {
    events += b.events;
    if (b.first !== null && (first === null || b.first < first)) first = b.first;
    if (b.last !== null && (last === null || b.last > last)) last = b.last;
  }
  return { ok: true, businesses: all.slice(0, MAX_LISTED), total: all.length, events, first, last };
}

function readJson(bytes: Uint8Array): MetaResult {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8').decode(bytes));
  } catch {
    return fail('bad-json');
  }
  return summarize(json) ?? fail('wrong-json');
}

async function readZip(file: Blob): Promise<MetaResult> {
  try {
    const entries = await listZip(file);
    const entry = entries.find((e) => ENTRY.test(e.name));
    if (!entry) return fail(entries.some((e) => ENTRY_HTML.test(e.name)) ? 'html-export' : 'no-entry');
    if (entry.size > MAX_JSON || entry.compressedSize > MAX_JSON) return fail('too-big');
    if (entry.method === 8 && !canInflate()) return fail('no-unzip');
    return readJson(await readEntry(file, entry, MAX_JSON));
  } catch (err) {
    // It began like a zip, so whatever went wrong reading it, it's a zip we can't open.
    return fail(err instanceof ZipTooBig ? 'too-big' : 'bad-zip');
  }
}

/** Reads one dropped file. Never throws: anything unexpected is a wrong or damaged file. */
export async function readExport(file: Blob): Promise<MetaResult> {
  try {
    if (await looksLikeZip(file)) return await readZip(file);
    // Not a zip. JSON starts with { or [, after an optional byte order mark and blank space.
    const head = new TextDecoder().decode(await file.slice(0, 256).arrayBuffer()).replace(/^\uFEFF/, '').trimStart();
    if (/^<(!doctype|html)/i.test(head)) return fail('html-export');
    if (head[0] !== '{' && head[0] !== '[') return fail('not-export');
    if (file.size > MAX_JSON) return fail('too-big');
    return readJson(new Uint8Array(await file.arrayBuffer()));
  } catch {
    return fail('not-export');
  }
}

/** Reads what was dropped. Meta can split an export over several zips, so the first file that works wins. */
export async function readExports(files: Blob[]): Promise<MetaResult> {
  let first: MetaResult | null = null;
  for (const f of files) {
    const r = await readExport(f);
    if (r.ok) return r;
    first ??= r;
  }
  return first ?? fail('not-export');
}

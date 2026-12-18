import { isIP } from 'node:net';

/**
 * One address or CIDR block in the spelling the edge reads, or null when the text is neither.
 * The edge fails a whole list on one bad line, so nothing gets through here that it would refuse.
 */
export function entry(text) {
  const s = String(text).trim().toLowerCase();
  const [addr, bits, extra] = s.split('/');
  const v = isIP(addr);
  if (!v || extra !== undefined || addr.includes('%')) return null;
  if (bits === undefined) return addr;
  if (!/^\d{1,3}$/.test(bits) || Number(bits) > (v === 4 ? 32 : 128)) return null;
  return `${addr}/${Number(bits)}`;
}

/** Every string under one of `keys`, anywhere in a JSON document. */
function collect(value, keys, out) {
  if (Array.isArray(value)) for (const v of value) collect(v, keys, out);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (keys.includes(k) && typeof v === 'string') out.push(v);
      else collect(v, keys, out);
    }
  }
  return out;
}

/**
 * Reads one downloaded source into entries.
 * "lines": the first field of each line, split on a comma or white space. Blank lines and # comments are skipped.
 * "json": every string under the named keys.
 * One entry that is not an address or a block fails the source: a page of HTML must never become half a list.
 */
export function parseSource(text, src) {
  let raw;
  if (src.format === 'json') raw = collect(JSON.parse(text), src.keys ?? [], []).filter(s => s !== '');
  else if (src.format === 'lines') raw = text.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => l.split(/[,\s]/)[0]);
  else throw new Error(`${src.name}: unknown format ${JSON.stringify(src.format)}`);
  const out = new Set();
  for (const r of raw) {
    const e = entry(r);
    if (e === null) throw new Error(`${src.name}: ${JSON.stringify(r.slice(0, 60))} is not an address or a CIDR block`);
    out.add(e);
  }
  if (out.size < (src.min ?? 1)) throw new Error(`${src.name}: ${out.size} entries, expected at least ${src.min ?? 1}`);
  return [...out];
}

/** The text of one list file: a comment per source, then every entry once, sorted. */
export function listFile(parts, date) {
  const all = new Set();
  const head = [];
  for (const { src, entries } of parts) {
    head.push(`# ${src.name}, ${entries.length} entries, fetched ${date} from ${src.url}`);
    for (const e of entries) all.add(e);
  }
  return { text: [...head, ...[...all].sort()].join('\n') + '\n', count: all.size };
}

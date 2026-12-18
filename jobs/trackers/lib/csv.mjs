// A small RFC 4180 reader. The WhoTracks.me files are plain, but a quoted field must not break the build.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

export function parseLine(line) {
  if (!line.includes('"')) return line.split(',');
  const out = [];
  let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Yields one object per row, keyed by the header. Only `columns` are kept, and each one must exist. */
export async function* readCsv(file, columns) {
  const rl = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  let idx = null;
  for await (const line of rl) {
    if (!line) continue;
    const cells = parseLine(line);
    if (!idx) {
      idx = columns.map(c => {
        const i = cells.indexOf(c);
        if (i < 0) throw new Error(`${file}: no "${c}" column`);
        return i;
      });
      continue;
    }
    const row = {};
    for (let k = 0; k < columns.length; k++) row[columns[k]] = cells[idx[k]] ?? '';
    yield row;
  }
  if (!idx) throw new Error(`${file}: empty`);
}

export async function readCsvAll(file, columns) {
  const rows = [];
  for await (const r of readCsv(file, columns)) rows.push(r);
  return rows;
}

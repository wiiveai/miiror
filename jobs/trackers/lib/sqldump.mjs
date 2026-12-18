// Reads the INSERT rows out of a SQLite dump without running it. The dump is downloaded, so it is data, never code.

function columnsOf(sql, table) {
  const m = new RegExp(`CREATE TABLE "?${table}"?\\s*\\(([^;]*)\\);`, 'i').exec(sql);
  if (!m) throw new Error(`tracker database: no "${table}" table`);
  const cols = [];
  let depth = 0, cur = '';
  for (const ch of m[1] + ',') {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      const word = cur.trim().split(/\s+/)[0];
      if (word && !/^(FOREIGN|PRIMARY|UNIQUE|CHECK|CONSTRAINT)$/i.test(word)) cols.push(word.replace(/"/g, ''));
      cur = '';
    } else cur += ch;
  }
  return cols;
}

function parseValues(sql, i) {
  const vals = [];
  for (;;) {
    while (sql[i] === ' ') i++;
    if (sql[i] === "'") {
      let s = '';
      for (i++; ; i++) {
        if (i >= sql.length) throw new Error('tracker database: unterminated string');
        if (sql[i] === "'") { if (sql[i + 1] === "'") { s += "'"; i++; } else break; }
        else s += sql[i];
      }
      i++;
      vals.push(s);
    } else {
      const m = /[^,)]*/y;
      m.lastIndex = i;
      const raw = m.exec(sql)[0].trim();
      i += m.lastIndex - i;
      vals.push(raw.toUpperCase() === 'NULL' || raw === '' ? null : Number.isNaN(Number(raw)) ? raw : Number(raw));
    }
    while (sql[i] === ' ') i++;
    if (sql[i] === ',') { i++; continue; }
    if (sql[i] === ')') return [vals, i + 1];
    throw new Error(`tracker database: unexpected "${sql[i]}" at ${i}`);
  }
}

/** Returns { table: [ {column: value} ] } for the named tables. */
export function readDump(sql, tables) {
  const out = {};
  const cols = {};
  for (const t of tables) { out[t] = []; cols[t] = columnsOf(sql, t); }
  const re = /^INSERT INTO "?(\w+)"? VALUES\(/gm;
  let m;
  while ((m = re.exec(sql))) {
    const [vals, end] = parseValues(sql, re.lastIndex);
    re.lastIndex = end;
    const t = m[1];
    if (!out[t]) continue;
    const row = {};
    cols[t].forEach((c, k) => { row[c] = vals[k] ?? null; });
    out[t].push(row);
  }
  return out;
}

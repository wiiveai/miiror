import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { Reader } from 'mmdb-lib';

export const sha256 = buf => createHash('sha256').update(buf).digest('hex');

/** GET over https only. Returns the body, or null on a 404 when `missingOk` is set. */
export async function get(url, { fetch = globalThis.fetch, maxBytes = 256 << 20, missingOk = false } = {}) {
  if (!/^https:\/\//.test(url)) throw new Error(`${url}: only https downloads are allowed`);
  const res = await fetch(url, { redirect: 'follow' });
  if (res.status === 404 && missingOk) return null;
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error(`${url}: ${buf.length} bytes, more than the ${maxBytes} allowed`);
  return buf;
}

/**
 * Unpacks one monthly database and opens it, so a file the edge could not load never leaves this job.
 * Checks the type the file gives itself, its size, and that a lookup works.
 */
export function openDatabase(gz, spec, maxBytes) {
  let buf;
  try {
    buf = gunzipSync(gz, { maxOutputLength: maxBytes });
  } catch (e) {
    throw new Error(`${spec.file}: not a gzip file, or larger than ${maxBytes} bytes unpacked (${e.code ?? e.message})`);
  }
  let reader;
  try {
    reader = new Reader(buf);
    reader.get('203.0.113.1');
    reader.get('2001:db8::1');
  } catch (e) {
    throw new Error(`${spec.file}: not a readable MaxMind-format database (${e.message})`);
  }
  const { databaseType, nodeCount, buildEpoch } = reader.metadata;
  if (!String(databaseType).startsWith(spec.type)) throw new Error(`${spec.file}: database type is ${JSON.stringify(databaseType)}, expected ${spec.type}`);
  if (nodeCount < (spec.minNodes ?? 1)) throw new Error(`${spec.file}: ${nodeCount} nodes, expected at least ${spec.minNodes}. The file is too small to be the real one.`);
  return { buf, databaseType, nodeCount, built: new Date(buildEpoch).toISOString().slice(0, 10) };
}

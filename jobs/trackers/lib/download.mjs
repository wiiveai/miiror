import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export async function sha256(file) {
  const h = createHash('sha256');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}

const HEX64 = /^[0-9a-f]{64}$/;

/** Fails unless file has the pinned SHA-256. A missing or malformed pin is a failure, never a pass. */
export async function verifyFile(file, want, label = file) {
  if (typeof want !== 'string' || !HEX64.test(want)) throw new Error(`${label}: no SHA-256 pin, or not 64 lowercase hex characters. Refusing to use an unverified file.`);
  const got = await sha256(file);
  if (got !== want) throw new Error(`${label}: sha256 is ${got}, pinned ${want}. The file changed, or the pin is for another version.`);
  return got;
}

/**
 * Downloads url to file unless a copy with the pinned hash is already there. Fails on any other hash.
 * `want` must be a SHA-256 pin. Only `unpinned: true` (used by --write-pins) skips the check, and it must be asked for.
 */
export async function fetchPinned(url, file, want, { fetch = globalThis.fetch, log = () => {}, unpinned = false } = {}) {
  if (!/^https:\/\//.test(url)) throw new Error(`${url}: only https downloads are allowed`);
  if (!unpinned && (typeof want !== 'string' || !HEX64.test(want))) throw new Error(`${url}: no SHA-256 pin, or not 64 lowercase hex characters. Refusing to download unverified.`);
  const have = await stat(file).then(() => sha256(file), () => null);
  if (!unpinned && have === want) { log(`cached  ${url}`); return file; }
  log(`get     ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  const got = await sha256(tmp);
  if (!unpinned && got !== want) throw new Error(`${url}: sha256 is ${got}, pinned ${want}. The file changed, or the pin is for another version.`);
  await rename(tmp, file);
  return file;
}

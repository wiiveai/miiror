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

/** Downloads url to file unless a copy with the pinned hash is already there. Fails on any other hash. */
export async function fetchPinned(url, file, want, { fetch = globalThis.fetch, log = () => {} } = {}) {
  const have = await stat(file).then(() => sha256(file), () => null);
  if (have && have === want) { log(`cached  ${url}`); return file; }
  log(`get     ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.part`;
  await pipeline(Readable.fromWeb(res.body), createWriteStream(tmp));
  const got = await sha256(tmp);
  if (want && got !== want) throw new Error(`${url}: sha256 is ${got}, pinned ${want}. The file changed, or the pin is for another version.`);
  await rename(tmp, file);
  return file;
}

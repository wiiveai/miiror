// A zip reader that takes only what it needs: the directory at the end, then the one entry asked for.
// It works on a Blob, so a 4 GB export is never held in memory. Nothing here can send anything.

export interface ZipEntry {
  name: string;
  method: number;
  encrypted: boolean;
  compressedSize: number;
  size: number;
  offset: number;
}

export class ZipError extends Error {}
/** A zip that is well formed but asks for more memory than this tab should give it. */
export class ZipTooBig extends ZipError {}

const EOCD = 0x06054b50, EOCD64 = 0x06064b50, LOCATOR64 = 0x07064b50, CENTRAL = 0x02014b50, LOCAL = 0x04034b50;
// The directory is held in memory whole, so it is capped. 100,000 files need about 10 MB of it.
export const MAX_DIRECTORY = 32 * 1024 * 1024;
export const MAX_ENTRIES = 250_000;

const view = async (blob: Blob, start: number, end: number): Promise<DataView> => {
  if (start < 0 || end > blob.size || start > end) throw new ZipError('range');
  return new DataView(await blob.slice(start, end).arrayBuffer());
};
const u64 = (v: DataView, at: number): number => {
  const n = v.getBigUint64(at, true);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new ZipError('size');
  return Number(n);
};

export const looksLikeZip = async (blob: Blob): Promise<boolean> => {
  if (blob.size < 4) return false;
  const sig = (await view(blob, 0, 4)).getUint32(0, true);
  return sig === LOCAL || sig === EOCD;
};

/** Every entry in the zip's central directory. Throws ZipError when the file is cut short or isn't a zip. */
export async function listZip(blob: Blob): Promise<ZipEntry[]> {
  // The end record is 22 bytes plus a comment of up to 65,535.
  const tailStart = Math.max(0, blob.size - 65_557);
  const tail = await view(blob, tailStart, blob.size);
  let at = tail.byteLength - 22;
  while (at >= 0 && tail.getUint32(at, true) !== EOCD) at--;
  if (at < 0) throw new ZipError('no end record');

  let count = tail.getUint16(at + 10, true), dirSize = tail.getUint32(at + 12, true), dirOffset = tail.getUint32(at + 16, true);
  if (count === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) {
    const loc = at - 20;
    if (loc < 0 || tail.getUint32(loc, true) !== LOCATOR64) throw new ZipError('no zip64 locator');
    const end64 = u64(tail, loc + 8);
    const rec = await view(blob, end64, end64 + 56);
    if (rec.getUint32(0, true) !== EOCD64) throw new ZipError('no zip64 end record');
    count = u64(rec, 32); dirSize = u64(rec, 40); dirOffset = u64(rec, 48);
  }
  if (dirSize > MAX_DIRECTORY || count > MAX_ENTRIES) throw new ZipTooBig('directory too large');

  const dir = await view(blob, dirOffset, dirOffset + dirSize);
  const utf8 = new TextDecoder();
  const entries: ZipEntry[] = [];
  for (let p = 0, i = 0; i < count; i++) {
    if (p + 46 > dir.byteLength || dir.getUint32(p, true) !== CENTRAL) throw new ZipError('bad directory');
    const flags = dir.getUint16(p + 8, true), method = dir.getUint16(p + 10, true);
    let compressedSize = dir.getUint32(p + 20, true), size = dir.getUint32(p + 24, true), offset = dir.getUint32(p + 42, true);
    const nameLen = dir.getUint16(p + 28, true), extraLen = dir.getUint16(p + 30, true), commentLen = dir.getUint16(p + 32, true);
    if (p + 46 + nameLen + extraLen + commentLen > dir.byteLength) throw new ZipError('bad directory');
    const name = utf8.decode(new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nameLen));

    // Zip64: the real sizes sit in extra field 0x0001, in this order, one for each field that's maxed out.
    for (let e = p + 46 + nameLen, stop = e + extraLen; e + 4 <= stop;) {
      const id = dir.getUint16(e, true), len = dir.getUint16(e + 2, true);
      if (id === 1) {
        let f = e + 4;
        const need = (size === 0xffffffff ? 8 : 0) + (compressedSize === 0xffffffff ? 8 : 0) + (offset === 0xffffffff ? 8 : 0);
        if (need > len || f + need > stop) throw new ZipError('bad zip64 field');
        if (size === 0xffffffff) { size = u64(dir, f); f += 8; }
        if (compressedSize === 0xffffffff) { compressedSize = u64(dir, f); f += 8; }
        if (offset === 0xffffffff) offset = u64(dir, f);
      }
      e += 4 + len;
    }
    entries.push({ name, method, encrypted: (flags & 1) === 1, compressedSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export const canInflate = (): boolean => typeof DecompressionStream === 'function';

/**
 * The bytes of one entry, inflated by the browser's own DecompressionStream.
 * The sizes in the directory are whatever the file's author wrote, so they are not trusted:
 * the output is counted as it arrives and the read stops at `max` bytes. A zip bomb ends there.
 */
export async function readEntry(blob: Blob, entry: ZipEntry, max: number): Promise<Uint8Array> {
  if (entry.encrypted) throw new ZipError('encrypted');
  if (entry.size > max || entry.compressedSize > max) throw new ZipTooBig('entry too large');
  const head = await view(blob, entry.offset, entry.offset + 30);
  if (head.getUint32(0, true) !== LOCAL) throw new ZipError('bad local header');
  const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  if (start + entry.compressedSize > blob.size) throw new ZipError('cut short');
  const data = blob.slice(start, start + entry.compressedSize);
  if (entry.method === 0) return new Uint8Array(await data.arrayBuffer());
  if (entry.method !== 8) throw new ZipError('method');

  const inflated = data.stream().pipeThrough(new DecompressionStream('deflate-raw') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
  const reader = inflated.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        void reader.cancel().catch(() => {});
        throw new ZipTooBig('inflates too large');
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof ZipError) throw err;
    throw new ZipError('inflate');
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.byteLength; }
  return out;
}

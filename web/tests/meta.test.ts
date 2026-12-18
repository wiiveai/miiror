import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FAILS, GUIDE } from '../src/meta/copy';
import { EXPECTED, fixText, MAX_JSON, MAX_LISTED, MAX_NAME, readExport, readExports, summarize, type MetaFailCode, type MetaReport } from '../src/meta/parse';
import { MAX_ENTRIES } from '../src/meta/zip';
import { makeZip } from './helpers/zip';

const fixture = readFileSync(fileURLToPath(new URL(`../fixtures/meta/${EXPECTED}`, import.meta.url)));
const INNER = `apps_and_websites_off_of_facebook/${EXPECTED}`;
const blob = (b: Uint8Array | string) => new Blob([b as BlobPart]);
const day = (y: number, m: number, d: number, h = 0) => Date.UTC(y, m - 1, d, h) / 1000;

const ok = async (b: Blob): Promise<MetaReport> => {
  const r = await readExport(b);
  if (!r.ok) throw new Error(`expected a report, got ${r.code}`);
  return r;
};
const code = async (b: Blob): Promise<MetaFailCode | 'ok'> => {
  const r = await readExport(b);
  return r.ok ? 'ok' : r.code;
};

describe('the Meta export reader', () => {
  it('lists each business with its event count, sorted by count', async () => {
    const r = await ok(blob(fixture));
    expect(r.businesses.map((b) => [b.name, b.events])).toEqual([
      ['Tallow & Finch Outfitters', 9],
      ['northgate-cycles.example', 6],
      ['Café Orbit', 4],
      ['Lumen Parcel Co.', 3],
      ['Quillfeather Games', 3],
      ['harbor-pantry.example', 2],
      ['Odd Kettle Tea', 2],
      ['Brindle Street Pharmacy', 1],
    ]);
    expect(r.events).toBe(30);
  });

  it('gives each business its first and last date from the events themselves', async () => {
    const r = await ok(blob(fixture));
    const by = Object.fromEntries(r.businesses.map((b) => [b.name, b]));
    expect(by['Tallow & Finch Outfitters'].first).toBe(day(2021, 3, 3, 9));
    expect(by['Tallow & Finch Outfitters'].last).toBe(day(2021, 3, 3, 9) + 8 * 211 * 86400);
    // Listed twice in the file: the 2 entries are one business.
    expect(by['Odd Kettle Tea'].last).toBe(day(2026, 11, 9, 12));
    expect(r.first).toBe(day(2021, 3, 3, 9));
    expect(r.last).toBe(day(2026, 11, 9, 12));
  });

  it('counts an event with no timestamp and shows no date for it', async () => {
    const r = await ok(blob(fixture));
    expect(r.businesses.find((b) => b.name === 'Brindle Street Pharmacy')).toEqual({ name: 'Brindle Street Pharmacy', events: 1, first: null, last: null });
  });

  it('reads the same list out of a zip: deflated, stored and zip64', async () => {
    const want = await ok(blob(fixture));
    const others = [{ name: 'start_here.html', data: '<html></html>' }, { name: 'apps_and_websites_off_of_facebook/connected_apps_and_websites.json', data: '{}' }];
    expect(await ok(blob(makeZip([...others, { name: INNER, data: fixture }])))).toEqual(want);
    expect(await ok(blob(makeZip([{ name: INNER, data: fixture, store: true }, ...others])))).toEqual(want);
    expect(await ok(blob(makeZip([...others, { name: INNER, data: fixture }], { zip64: true })))).toEqual(want);
  });

  it('reads the older file name and key', async () => {
    const old = JSON.stringify({ off_facebook_activity: [{ name: 'Lumen Parcel Co.', events: [{ id: 1, type: 'PURCHASE', timestamp: 1700000000 }] }] });
    const r = await ok(blob(makeZip([{ name: 'ads_and_businesses/your_off-facebook_activity.json', data: old }])));
    expect(r.businesses).toEqual([{ name: 'Lumen Parcel Co.', events: 1, first: 1700000000, last: 1700000000 }]);
  });

  it('accepts a real file that lists nothing', async () => {
    expect(await ok(blob('{"off_facebook_activity_v2":[]}'))).toEqual({ ok: true, businesses: [], total: 0, events: 0, first: null, last: null });
  });

  it('undoes Meta\'s byte-by-byte escaping and leaves other text alone', () => {
    expect(fixText('Caf\u00c3\u00a9 Orbit')).toBe('Café Orbit');
    expect(fixText('Café Orbit')).toBe('Café Orbit');
    expect(fixText('Tallow & Finch')).toBe('Tallow & Finch');
    expect(fixText('日本')).toBe('日本');
  });

  it('reads a millisecond timestamp as milliseconds', () => {
    expect(summarize([{ name: 'a', events: [{ timestamp: 1700000000000 }] }])?.businesses[0].first).toBe(1700000000);
  });
});

describe('a wrong or damaged file', () => {
  const zip = makeZip([{ name: INNER, data: fixture }]);

  it('names the case', async () => {
    expect(await code(blob('just some notes'))).toBe('not-export');
    expect(await code(blob(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])))).toBe('not-export');
    expect(await code(blob(''))).toBe('not-export');
    expect(await code(blob('{"profile_v2":{"name":"user-A"}}'))).toBe('wrong-json');
    expect(await code(blob('[{"title":"a post"}]'))).toBe('wrong-json');
    expect(await code(blob(fixture.subarray(0, fixture.length >> 1)))).toBe('bad-json');
    expect(await code(blob('<!DOCTYPE html><html><body>Your activity off Meta technologies</body></html>'))).toBe('html-export');
  });

  it('names the case for a zip', async () => {
    expect(await code(blob(zip.subarray(0, zip.length - 40)))).toBe('bad-zip');
    expect(await code(blob(zip.subarray(0, 200)))).toBe('bad-zip');
    const flipped = Buffer.from(zip);
    flipped.fill(0xff, 80, 400); // the deflate stream, not the headers
    expect(['bad-zip', 'bad-json']).toContain(await code(blob(flipped)));
    expect(await code(blob(makeZip([{ name: 'photos/readme.txt', data: 'hello' }])))).toBe('no-entry');
    expect(await code(blob(makeZip([{ name: 'apps_and_websites_off_of_facebook/your_activity_off_meta_technologies.html', data: '<html>' }])))).toBe('html-export');
    expect(await code(blob(makeZip([{ name: INNER, data: '{"off_facebook_activity_v2":[' }])))).toBe('bad-json');
  });

  it('takes the first file that works when several are dropped', async () => {
    const r = await readExports([blob(makeZip([{ name: 'photos/readme.txt', data: 'hello' }])), blob(zip)]);
    expect(r.ok).toBe(true);
    expect(await readExports([blob('nope'), blob(makeZip([]))])).toEqual({ ok: false, code: 'not-export' });
    expect(await readExports([])).toEqual({ ok: false, code: 'not-export' });
  });

  it('has a plain message for every case, and each one says what was expected', () => {
    expect(Object.keys(FAILS).sort()).toEqual(['bad-json', 'bad-zip', 'html-export', 'no-entry', 'no-unzip', 'not-export', 'too-big', 'too-slow', 'wrong-json']);
    for (const [c, text] of Object.entries(FAILS)) {
      expect(text, c).toContain(EXPECTED);
      expect(text, c).not.toMatch(/—|undefined/);
    }
  });
});

describe('a hostile file', () => {
  const big = MAX_JSON + 1024 * 1024;

  it('stops a zip bomb at the size limit, whatever size the zip claims', async () => {
    // 129 MB of blank space deflates to about 125 KB. The headers say it holds 2 bytes.
    const bomb = makeZip([{ name: INNER, data: Buffer.alloc(big, 0x20), claim: 2 }]);
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(await code(blob(bomb))).toBe('too-big');
    expect(await code(blob(makeZip([{ name: INNER, data: Buffer.alloc(big, 0x20), claim: 2 }], { zip64: true })))).toBe('too-big');
  }, 30_000);

  it('refuses an entry that says it is over the limit without reading it', async () => {
    expect(await code(blob(makeZip([{ name: INNER, data: '{}', claim: big }])))).toBe('too-big');
    expect(await code(blob(makeZip([{ name: INNER, data: '{}', store: true, claim: 0xfffffffe }])))).toBe('too-big');
  });

  it('refuses a JSON file over the limit by its size alone', async () => {
    // A stand-in with the size and the first bytes of a huge file. Nothing else may be read.
    const huge = { size: big, slice: (a: number, b: number) => blob('{"off_facebook_activity_v2":[').slice(a, b), arrayBuffer: () => { throw new Error('read whole'); } };
    expect(await code(huge as unknown as Blob)).toBe('too-big');
  });

  it('refuses a zip that claims more files than a real export has', async () => {
    const zip = makeZip([{ name: INNER, data: fixture }], { zip64: true });
    const rec = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x06, 0x06]));
    zip.writeBigUInt64LE(BigInt(MAX_ENTRIES + 1), rec + 32);
    expect(await code(blob(zip))).toBe('too-big');
    zip.writeBigUInt64LE(1n, rec + 32);
    zip.writeBigUInt64LE(2n ** 40n, rec + 40); // a directory of 1 TB
    expect(await code(blob(zip))).toBe('too-big');
  });

  it('reads a zip of thousands of files', async () => {
    const many = Array.from({ length: 20_000 }, (_, i) => ({ name: `posts/media/${i}.jpg`, data: '', store: true }));
    expect((await ok(blob(makeZip([...many, { name: INNER, data: fixture }])))).total).toBe(8);
  });

  it('calls a broken zip64 record a damaged zip', async () => {
    const zip = makeZip([{ name: INNER, data: fixture }], { zip64: true });
    const dir = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    zip.writeUInt16LE(4, dir + 46 + INNER.length + 2); // the zip64 field now says it holds 4 bytes, not 24
    expect(await code(blob(zip))).toBe('bad-zip');
  });

  it('is not fooled by path tricks: only the file name is matched, and nothing is written anywhere', async () => {
    expect((await ok(blob(makeZip([{ name: `../../../etc/${EXPECTED}`, data: fixture }])))).total).toBe(8);
    expect(await code(blob(makeZip([{ name: `${EXPECTED}/../../passwd`, data: fixture }])))).toBe('no-entry');
    expect(await code(blob(makeZip([{ name: `not_${EXPECTED}`, data: fixture }])))).toBe('no-entry');
  });

  it('calls JSON nested too deep to parse damaged, and does not crash', async () => {
    expect(await code(blob('['.repeat(2_000_000)))).toBe('bad-json');
    expect(await code(blob(`{"off_facebook_activity_v2":${'['.repeat(500_000)}${']'.repeat(500_000)}}`))).toBe('wrong-json');
  });

  it('hands the page at most MAX_LISTED rows and still counts every business', () => {
    const r = summarize({ off_facebook_activity_v2: Array.from({ length: 300_000 }, (_, i) => ({ name: `shop-${i}`, events: [{ timestamp: 1_700_000_000 + i }] })) })!;
    expect(r.businesses).toHaveLength(MAX_LISTED);
    expect(r.total).toBe(300_000);
    expect(r.events).toBe(300_000);
    expect(r.first).toBe(1_700_000_000);
    expect(r.last).toBe(1_700_299_999);
  });

  it('cuts a name that is too long to be a name', () => {
    const r = summarize([{ name: 'x'.repeat(5_000_000), events: [] }])!;
    expect(r.businesses[0].name).toBe(`${'x'.repeat(MAX_NAME)}…`);
  });

  it('shows no date for a timestamp that is not a date', () => {
    for (const timestamp of [1e300, 1e15 * 1000, -5, Number.MAX_VALUE, '1700000000', null]) {
      expect(summarize([{ name: 'a', events: [{ timestamp }] }])?.businesses[0], String(timestamp)).toEqual({ name: 'a', events: 1, first: null, last: null });
    }
  });

  it('does not take an empty list for the file', async () => {
    expect(await code(blob('[]'))).toBe('wrong-json');
    expect(await code(blob('{}'))).toBe('wrong-json');
  });

  it('keeps names as plain strings, markup and all', () => {
    const name = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    expect(summarize([{ name, events: [] }])?.businesses[0].name).toBe(name);
    expect(summarize([{ name: '__proto__', events: [{}] }, { name: 'constructor', events: [] }])?.businesses.map((b) => b.name)).toEqual(['__proto__', 'constructor']);
  });
});

describe('the Meta reader stays in the browser', () => {
  const dir = fileURLToPath(new URL('../src/meta/', import.meta.url));
  const files = readdirSync(dir).map((f) => [f, readFileSync(dir + f, 'utf8')] as const);

  it('has no request or storage API anywhere in src/meta', () => {
    const OUT = /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|RTCPeerConnection|importScripts|localStorage|sessionStorage|indexedDB|document\.cookie|caches\.|https?:\/\//;
    expect(files.filter(([, text]) => OUT.test(text)).map(([f]) => f)).toEqual([]);
  });

  it('gives 7 download steps, each naming a Meta menu', () => {
    expect(GUIDE).toHaveLength(7);
    for (const step of GUIDE) expect(step).toMatch(/<b>[^<]+<\/b>/);
  });
});

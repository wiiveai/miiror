import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FAILS, GUIDE } from '../src/meta/copy';
import { EXPECTED, fixText, readExport, readExports, summarize, type MetaFailCode, type MetaReport } from '../src/meta/parse';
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
    expect(await ok(blob('{"off_facebook_activity_v2":[]}'))).toEqual({ ok: true, businesses: [], events: 0, first: null, last: null });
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
    for (const [c, text] of Object.entries(FAILS)) {
      expect(text, c).toContain(EXPECTED);
      expect(text, c).not.toMatch(/—|undefined/);
    }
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

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseLine, readCsvAll } from '../lib/csv.mjs';
import { fetchPinned } from '../lib/download.mjs';
import { placeFromRecord } from '../lib/locate.mjs';
import { readDump } from '../lib/sqldump.mjs';

test('csv: quoted fields and missing columns', async () => {
  assert.deepEqual(parseLine('a,"b,c","d ""e""",'), ['a', 'b,c', 'd "e"', '']);
  const f = fileURLToPath(new URL('./fixture/sites_trackers.csv', import.meta.url));
  const rows = await readCsvAll(f, ['site', 'tracker']);
  assert.ok(rows.some(r => r.site === 'blog-1.example' && r.tracker === 'adco_ads')); // quoted in the fixture
  await assert.rejects(readCsvAll(f, ['site', 'nope']), /no "nope" column/);
});

test('sql dump: reads rows without running the file', async () => {
  const sql = await readFile(fileURLToPath(new URL('./fixture/names.sql', import.meta.url)), 'utf8');
  const db = readDump(sql, ['categories', 'companies', 'trackers', 'tracker_domains']);
  assert.deepEqual(db.categories[0], { id: 4, name: 'advertising' });
  assert.equal(db.companies.length, 5); // the INSERT inside a description is text, not a row
  assert.match(db.companies[0].description, /^It's an ad company; with a semicolon,\na line break/);
  assert.deepEqual(db.trackers.find(t => t.id === 'orphan'), { id: 'orphan', name: 'Orphan', category_id: 4, website_url: null, company_id: null, ghostery_id: null, notes: null, alias: null });
  assert.equal(db.tracker_domains.length, 10);
  assert.throws(() => readDump(sql, ['missing']), /no "missing" table/);
});

test('download: refuses a file whose hash is not the pinned one', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pin-'));
  t.after(() => rm(dir, { recursive: true }));
  let calls = 0;
  const fetch = async () => { calls++; return new Response('hello'); };
  const good = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824';
  const file = join(dir, 'a', 'x.csv');
  await assert.rejects(fetchPinned('https://miiror.com/x', file, 'f'.repeat(64), { fetch }), /sha256 is 2cf24d.*pinned ffff/);
  await assert.rejects(readFile(file)); // nothing left behind under the real name
  await fetchPinned('https://miiror.com/x', file, good, { fetch });
  assert.equal(await readFile(file, 'utf8'), 'hello');
  await fetchPinned('https://miiror.com/x', file, good, { fetch });
  assert.equal(calls, 2); // the second good call used the cached copy
  await writeFile(file, 'tampered');
  await fetchPinned('https://miiror.com/x', file, good, { fetch });
  assert.equal(await readFile(file, 'utf8'), 'hello');
  await assert.rejects(fetchPinned('https://miiror.com/y', join(dir, 'y'), good, { fetch: async () => new Response('', { status: 404 }) }), /HTTP 404/);
});

test('location record: city, region and country, or nothing', () => {
  assert.deepEqual(placeFromRecord({ city: { names: { en: 'Paris', fr: 'Paris' } }, subdivisions: [{ names: { en: 'Île-de-France' } }], country: { iso_code: 'FR', names: { en: 'France' } } }),
    { city: 'Paris', region: 'Île-de-France', country: 'FR', countryName: 'France' });
  assert.equal(placeFromRecord({ city: { names: { en: 'Nowhere' } } }), null); // no country: not a place
  assert.equal(placeFromRecord(null), null);
});

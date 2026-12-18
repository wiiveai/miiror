import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildFrom, writeSnapshot } from '../build.mjs';
import { readJson, siteFiles } from '../lib/io.mjs';
import { locateSnapshot } from '../locate.mjs';

const fx = n => fileURLToPath(new URL(`./fixture/${n}`, import.meta.url));
const paths = { sites: fx('sites.csv'), sitesTrackers: fx('sites_trackers.csv'), trackers: fx('trackers.csv'), names: fx('names.sql') };
const NOW = new Date('2026-12-01T00:00:00Z');

// The shipped config, with only the fallback sites swapped for fixture ones.
async function config() {
  const cfg = await readJson(fileURLToPath(new URL('../config.json', import.meta.url)));
  cfg.top = { minCompanies: 2, news: { category: 'News and Portals' }, shopping: { sites: ['nope.example', 'shop-2.example'] }, social: { sites: ['chat-2.example', 'chat-1.example'] } };
  return cfg;
}

async function built() {
  const cfg = await config();
  const out = await mkdtemp(join(tmpdir(), 'trackers-'));
  const snap = await buildFrom(paths, cfg, NOW);
  await writeSnapshot(snap.files, out);
  return { out, cfg, ...snap };
}

// DNS stub: documentation addresses only. No test touches the network.
const DNS = {
  'adco-ads.example': ['203.0.113.10', '203.0.113.11'],
  'adco-serve.example': ['203.0.113.10'],
  'adco-stats.example': ['198.51.100.7'],
  'www.pxl.example': ['2001:db8::1'], // answers on www only
  'chatterbox.example': ['192.0.2.99'], // an address the database does not know
  'fastcdn.example': ['198.51.100.7'],
};
const PLACES = {
  '203.0.113.10': { city: 'Ashburn', region: 'Virginia', country: 'US', countryName: 'United States' },
  '203.0.113.11': { city: 'Ashburn', region: 'Virginia', country: 'US', countryName: 'United States' },
  '198.51.100.7': { city: 'Paris', country: 'FR', countryName: 'France' },
  '2001:db8::1': { country: 'SG', countryName: 'Singapore' }, // country only
};
function stubs() {
  const asked = [];
  return {
    asked,
    resolve: async host => { asked.push(host); if (!DNS[host]) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }); return DNS[host]; },
    lookup: ip => PLACES[ip] || null,
    geo: { source: 'Fixture City 2026-12-01' },
    now: NOW,
  };
}

test('writes one file per site under its first 2 characters', async t => {
  const { out } = await built();
  t.after(() => rm(out, { recursive: true }));
  const files = await siteFiles(out);
  assert.equal(files.length, 18); // 20 in the fixture, less quiet.example and the bad name
  assert.ok(files.includes(join('ne', 'news-1.example.json')));
  assert.ok(files.includes(join('sh', 'shop-6.example.json')));
  assert.deepEqual((await readdir(out)).filter(f => f.startsWith('_')).sort(), ['_meta.json', '_sites.json', '_top.json']);
  assert.deepEqual((await readdir(out)).filter(f => !f.startsWith('_')).sort(), ['bl', 'ch', 'ne', 'sh']);
  const sites = await readJson(join(out, '_sites.json'));
  assert.equal(sites.length, 18);
  assert.ok(!sites.includes('quiet.example') && !sites.includes('not-in-top.example'));
});

test('each file lists company, category, what it collects and tracker domains', async t => {
  const { out } = await built();
  t.after(() => rm(out, { recursive: true }));
  const f = await readJson(join(out, 'ne', 'news-1.example.json'));
  assert.equal(f.site, 'news-1.example');
  assert.equal(f.category, 'News and Portals');
  assert.deepEqual(f.companies, [
    { id: 'adco', company: 'AdCo', share: 0.9, categories: ['advertising', 'site_analytics'],
      collects: [{ signal: 'cookie', share: 0.6 }, { signal: 'id', share: 0.4 }, { signal: 'page', share: 0.3 }],
      domains: ['adco-ads.example', 'adco-serve.example', 'adco-stats.example'] },
    { id: 'pixelworks', company: 'Pixelworks Ltd.', share: 0.4, categories: ['site_analytics'],
      collects: [{ signal: 'cookie', share: 0.25 }], domains: ['pxl.example'] },
    { id: 'chatterbox', company: 'Chatterbox', share: 0.2, categories: ['social_media'],
      collects: [{ signal: 'page', share: 0.12 }], domains: ['chatterbox.example'] },
  ]);
  const blog = await readJson(join(out, 'bl', 'blog-1.example.json'));
  assert.equal('category' in blog, false); // "Uncategorized" is not a category
  assert.deepEqual(blog.companies.map(c => [c.id, c.collects]), [['fastcdn', []], ['adco', [{ signal: 'cookie', share: 0.6 }, { signal: 'page', share: 0.3 }]]]);
});

test('hides what the dataset cannot name', async t => {
  const { out, meta } = await built();
  t.after(() => rm(out, { recursive: true }));
  const all = JSON.stringify(await Promise.all((await siteFiles(out)).map(p => readFile(join(out, p), 'utf8'))));
  for (const hidden of ['orphan', 'mystery', 'brand_new', 'Fake', 'Not A Host']) assert.ok(!all.includes(hidden), hidden);
  assert.deepEqual((await readJson(join(out, 'ch', 'chat-3.example.json'))).companies.map(c => c.id), ['chatterbox']);
  assert.equal(meta.sites, 18);
  assert.equal(meta.sitesInSource, 19);
  assert.equal(meta.companies, 5);
  assert.deepEqual(meta.trackerRows, { seen: 71, named: 54 });
});

test('_top.json holds a news, a shopping and a social site', async t => {
  const { out } = await built();
  t.after(() => rm(out, { recursive: true }));
  const top = await readJson(join(out, '_top.json'));
  assert.deepEqual(Object.keys(top), ['news', 'shopping', 'social']);
  assert.equal(top.news.site, 'news-1.example'); // most visited in the category
  assert.equal(top.shopping.site, 'shop-2.example'); // first named site that exists
  assert.equal(top.social.site, 'chat-1.example'); // chat-2 has 1 company, under the minimum
  assert.deepEqual(top.news, await readJson(join(out, 'ne', 'news-1.example.json')));
});

test('_meta.json names source, version and licence, and a line the page can print', async t => {
  const { out, cfg } = await built();
  t.after(() => rm(out, { recursive: true }));
  const meta = await readJson(join(out, '_meta.json'));
  assert.equal(meta.source, 'WhoTracks.me');
  assert.equal(meta.version, cfg.source.version);
  assert.equal(meta.licence, 'CC BY 4.0');
  assert.match(meta.licenceUrl, /^https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/$/);
  assert.equal(meta.line, `Tracker data: WhoTracks.me by Ghostery, ${cfg.source.version}, CC BY 4.0. Company names: WhoTracks.me tracker database, ${cfg.names.version}, CC BY 4.0. miiror joined and trimmed them.`);
  assert.equal(meta.sources.length, 2);
  for (const s of meta.sources) { assert.equal(s.licence, 'CC BY 4.0'); assert.ok(s.version && s.url && s.sha256); }
  assert.equal(meta.generatedAt, NOW.toISOString());
  assert.equal(meta.signals.cookie, cfg.signals.cookie.text);
  assert.equal('geo' in meta, false); // step 2 has not run
});

test('no licence that forbids commercial use is pinned', async () => {
  const cfg = await readJson(fileURLToPath(new URL('../config.json', import.meta.url)));
  for (const s of [cfg.source, cfg.names]) assert.ok(!/NC|NonCommercial/i.test(s.licence), s.licence);
  // The tracker database turned CC BY-NC-SA in June 2023. The pin must stay before that.
  assert.ok(cfg.names.version < '2023-06', cfg.names.version);
  assert.match(cfg.names.url, new RegExp(cfg.names.commit));
});

test('step 2 writes city and country per company, with DNS stubbed', async t => {
  const { out } = await built();
  t.after(() => rm(out, { recursive: true }));
  const s = stubs();
  const geo = await locateSnapshot(out, s);

  const f = await readJson(join(out, 'ne', 'news-1.example.json'));
  const servers = Object.fromEntries(f.companies.map(c => [c.id, c.servers]));
  assert.deepEqual(servers.adco, [
    { city: 'Ashburn', region: 'Virginia', country: 'US', countryName: 'United States' }, // 2 domains
    { city: 'Paris', country: 'FR', countryName: 'France' },
  ]);
  assert.deepEqual(servers.pixelworks, [{ country: 'SG', countryName: 'Singapore' }]); // via www, no city in the database
  assert.equal(servers.chatterbox, undefined); // resolved, but the database has no answer: hidden

  const silent = (await readJson(join(out, 'bl', 'blog-2.example.json'))).companies[0];
  assert.equal(silent.id, 'silentco');
  assert.equal('servers' in silent, false); // did not resolve: hidden

  assert.deepEqual((await readJson(join(out, '_top.json'))).news, f);
  assert.equal(new Set(s.asked).size, s.asked.length); // each host asked once
  assert.ok(s.asked.includes('www.silent.example') && !s.asked.includes('www.adco-ads.example'));
  assert.deepEqual({ ...geo, note: undefined }, { source: 'Fixture City 2026-12-01', resolvedAt: NOW.toISOString(), domains: 7, domainsLocated: 5, note: undefined });
  assert.deepEqual((await readJson(join(out, '_meta.json'))).geo, geo);
});

test('step 2 can run again on its own output', async t => {
  const { out } = await built();
  t.after(() => rm(out, { recursive: true }));
  await locateSnapshot(out, stubs());
  const first = await readFile(join(out, 'ne', 'news-1.example.json'), 'utf8');
  await locateSnapshot(out, { ...stubs(), resolve: async () => { throw new Error('down'); } });
  const f = await readJson(join(out, 'ne', 'news-1.example.json'));
  assert.ok(f.companies.every(c => !('servers' in c))); // stale places are dropped, not kept
  await locateSnapshot(out, stubs());
  assert.equal(await readFile(join(out, 'ne', 'news-1.example.json'), 'utf8'), first);
});

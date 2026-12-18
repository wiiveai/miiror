import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { Reader } from 'mmdb-lib';
import { entry, parseSource } from '../lib/ranges.mjs';
import { build, previousMonth, write } from '../refresh.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '../../..');
const fixture = name => readFile(join(here, 'fixture', name));
const realConfig = async () => JSON.parse(await readFile(join(here, '../config.json'), 'utf8'));

// The real config with the size floors lowered to fit the tiny fixtures. URLs, formats and keys are the real ones.
async function config() {
  const cfg = await realConfig();
  for (const f of cfg.databases.files) f.minNodes = 1;
  for (const l of cfg.lists) for (const s of l.sources) s.min = 1;
  return cfg;
}

// What each source answers, in the shape the real one has, with documentation addresses.
const bodies = {
  'https://check.torproject.org/torbulkexitlist': '192.0.2.77\n198.51.100.9\n192.0.2.77\n',
  'https://mask-api.icloud.com/egress-ip-ranges.csv': '203.0.113.128/25,CH,CH-ZH,Zurich,\n2001:db8:3000::/64,PT,PT-11,Lisbon,\n',
  'https://ip-ranges.amazonaws.com/ip-ranges.json': JSON.stringify({
    syncToken: '1', createDate: '2026-12-01-00-00-00',
    prefixes: [{ ip_prefix: '198.51.100.0/25', region: 'xx-example-1', service: 'AMAZON' }],
    ipv6_prefixes: [{ ipv6_prefix: '2001:db8:2000::/40', region: 'xx-example-1', service: 'AMAZON' }],
  }),
  'https://www.gstatic.com/ipranges/cloud.json': JSON.stringify({
    syncToken: '1', creationTime: '2026-12-01T00:00:00',
    prefixes: [{ ipv4Prefix: '198.51.100.128/26', service: 'Google Cloud', scope: 'xx-example1' }, { ipv6Prefix: '2001:db8:2100::/40', service: 'Google Cloud', scope: 'xx-example1' }],
  }),
};

// A fetch that never touches the network. `over` replaces or removes (null: 404) single URLs.
async function fakeFetch(over = {}) {
  const table = {
    ...bodies,
    'https://download.db-ip.com/free/dbip-city-lite-2026-12.mmdb.gz': await fixture('dbip-city-lite-2026-12.mmdb.gz'),
    'https://download.db-ip.com/free/dbip-asn-lite-2026-12.mmdb.gz': await fixture('dbip-asn-lite-2026-12.mmdb.gz'),
    ...over,
  };
  const asked = [];
  const fetch = async url => {
    asked.push(url);
    const body = table[url];
    if (body === undefined || body === null) return new Response('not found', { status: 404 });
    return new Response(body, { status: 200 });
  };
  return { fetch, asked };
}

const now = new Date('2026-12-18T09:00:00Z');

test('downloads the monthly files, loads the tiny fixture database and writes what the edge reads', async t => {
  const out = await mkdtemp(join(tmpdir(), 'geo-'));
  t.after(() => rm(out, { recursive: true }));
  const { fetch } = await fakeFetch();
  const { files, meta } = await build(await config(), { fetch, now });
  await write(files, out);

  assert.deepEqual((await readdir(out)).sort(), ['_meta.json', 'datacenter.txt', 'dbip-asn-lite.mmdb', 'dbip-city-lite.mmdb', 'proxy.txt', 'tor.txt']);

  const city = new Reader(await readFile(join(out, 'dbip-city-lite.mmdb')));
  assert.equal(city.metadata.databaseType, 'DBIP-City-Lite');
  const zurich = city.get('203.0.113.9');
  assert.equal(zurich.city.names.en, 'Zurich');
  assert.equal(zurich.country.iso_code, 'CH');
  assert.deepEqual(zurich.location, { latitude: 47.3769, longitude: 8.5417 });
  assert.equal(city.get('2001:db8:1000::1').city.names.en, 'Lisbon');
  assert.equal(city.get('192.0.2.200'), null);

  const asn = new Reader(await readFile(join(out, 'dbip-asn-lite.mmdb')));
  assert.deepEqual(asn.get('198.51.100.70'), { autonomous_system_number: 64497, autonomous_system_organization: 'Example Hosting LLC' });

  const lines = async f => (await readFile(join(out, f), 'utf8')).split('\n').filter(l => l && !l.startsWith('#'));
  assert.deepEqual(await lines('tor.txt'), ['192.0.2.77', '198.51.100.9']); // the repeat is written once
  assert.deepEqual(await lines('proxy.txt'), ['2001:db8:3000::/64', '203.0.113.128/25']);
  assert.deepEqual(await lines('datacenter.txt'), ['198.51.100.0/25', '198.51.100.128/26', '2001:db8:2000::/40', '2001:db8:2100::/40']);
  assert.match(await readFile(join(out, 'datacenter.txt'), 'utf8'), /^# AWS address ranges, 2 entries, fetched 2026-12-18 from https:\/\/ip-ranges\.amazonaws\.com\/ip-ranges\.json\n# Google Cloud/);

  assert.equal(meta.month, '2026-12');
  assert.equal(meta.line, 'IP Geolocation by DB-IP, December 2026');
  assert.equal(meta.creditUrl, 'https://db-ip.com');
  assert.equal(meta.licence, 'CC BY 4.0');
  assert.match(meta.databases['dbip-city-lite.mmdb'].sha256, /^[0-9a-f]{64}$/);
  assert.equal(meta.databases['dbip-city-lite.mmdb'].built, '2026-12-01');
  assert.equal(meta.lists['datacenter.txt'].entries, 4);
  assert.deepEqual(JSON.parse(await readFile(join(out, '_meta.json'), 'utf8')), meta);

  // The edge loads a file only when it matches the hash _meta.json gives it, and reads the day from "generated".
  assert.equal(meta.generated, '2026-12-18');
  const hashes = { ...meta.databases, ...meta.lists };
  for (const f of (await readdir(out)).filter(f => f !== '_meta.json')) {
    assert.equal(hashes[f].sha256, createHash('sha256').update(await readFile(join(out, f))).digest('hex'), f);
  }
  const go = await readFile(join(root, 'edge/geo/geo.go'), 'utf8');
  for (const tag of ['json:"generated"', 'json:"databases"', 'json:"lists"', 'json:"sha256"', 'MetaFile = "_meta.json"']) assert.ok(go.includes(tag), tag);
});

test('early in the month, before DB-IP has published, it takes the month before', async () => {
  const { fetch, asked } = await fakeFetch();
  const { meta } = await build(await config(), { fetch, now: new Date('2027-01-01T00:30:00Z') });
  assert.equal(meta.month, '2026-12');
  assert.equal(asked[0], 'https://download.db-ip.com/free/dbip-city-lite-2027-01.mmdb.gz');
  // A month that was asked for by name is never swapped for another.
  await assert.rejects(build(await config(), { fetch, now, month: '2026-11' }), /DB-IP has no files for 2026-11/);
  await assert.rejects(build(await config(), { fetch, now, month: '2026-13' }), /--month must look like/);
  assert.equal(previousMonth('2027-01'), '2026-12');
  assert.equal(previousMonth('2026-03'), '2026-02');
});

test('a download that is not the real thing stops the run before anything is written', async t => {
  const out = await mkdtemp(join(tmpdir(), 'geo-'));
  t.after(() => rm(out, { recursive: true }));
  const good = await fakeFetch();
  await write((await build(await config(), { fetch: good.fetch, now })).files, out);
  const before = await readFile(join(out, '_meta.json'), 'utf8');

  const city = 'https://download.db-ip.com/free/dbip-city-lite-2026-12.mmdb.gz';
  const fails = async (over, re, cfg) => {
    const { fetch } = await fakeFetch(over);
    await assert.rejects(build(cfg ?? await config(), { fetch, now }), re);
  };
  await fails({ [city]: 'an error page' }, /dbip-city-lite\.mmdb: not a gzip file/);
  await fails({ [city]: gzipSync('not a database') }, /dbip-city-lite\.mmdb: not a readable MaxMind-format database/);
  // The ASN database served under the city name.
  await fails({ [city]: await fixture('dbip-asn-lite-2026-12.mmdb.gz') }, /database type is "DBIP-ASN-Lite \(compat=GeoLite2-ASN\)", expected DBIP-City/);
  // The real size floors refuse a database as small as the fixture.
  await fails({}, /191 nodes, expected at least 1000000/, await realConfig());
  await fails({ 'https://check.torproject.org/torbulkexitlist': '<html>busy</html>\n' }, /Tor Project bulk exit list: "<html>busy<\/html>" is not an address/);
  await fails({ 'https://check.torproject.org/torbulkexitlist': '' }, /Tor Project bulk exit list: 0 entries, expected at least 1/);
  await fails({ 'https://www.gstatic.com/ipranges/cloud.json': null }, /cloud\.json: HTTP 404/);
  await fails({ 'https://ip-ranges.amazonaws.com/ip-ranges.json': '{"error":' }, /JSON/);

  assert.equal(await readFile(join(out, '_meta.json'), 'utf8'), before);
  assert.equal((await readdir(out)).length, 6);
});

test('only https, and only into its own folder', async t => {
  const cfg = await config();
  cfg.lists[0].sources[0].url = 'http://check.torproject.org/torbulkexitlist';
  const { fetch } = await fakeFetch();
  await assert.rejects(build(cfg, { fetch, now }), /only https downloads are allowed/);

  const dir = await mkdtemp(join(tmpdir(), 'geo-'));
  t.after(() => rm(dir, { recursive: true }));
  await writeFile(join(dir, 'something-else.txt'), 'keep me');
  await assert.rejects(write(new Map([['tor.txt', Buffer.from('')]]), dir), /not an earlier geo-refresh output/);
  await assert.rejects(write(new Map([['../tor.txt', Buffer.from('')]]), join(dir, 'new')), /refusing to write/);
  assert.deepEqual(await readdir(dir), ['something-else.txt']);
});

test('entries are spelled the way the edge reads them, or refused', () => {
  for (const [text, want] of [
    ['192.0.2.77', '192.0.2.77'], [' 198.51.100.0/24 ', '198.51.100.0/24'], ['2001:DB8::/32', '2001:db8::/32'], ['2001:db8::1', '2001:db8::1'],
    ['198.51.100.0/33', null], ['2001:db8::/129', null], ['192.0.2.300', null], ['192.0.2.1/', null], ['192.0.2.1/8/8', null],
    ['2001:db8::1%eth0', null], ['example.com', null], ['', null], ['192.0.2.1/-1', null],
  ]) assert.equal(entry(text), want, JSON.stringify(text));
  assert.deepEqual(parseSource('# header\n\n192.0.2.1 # note\n198.51.100.0/24,XX,region\n', { name: 't', format: 'lines' }), ['192.0.2.1', '198.51.100.0/24']);
  assert.deepEqual(parseSource('{"a":[{"cidr":"192.0.2.0/24","other":"x"},{"deep":{"cidr":"2001:db8::/48"}}]}', { name: 't', format: 'json', keys: ['cidr'] }), ['192.0.2.0/24', '2001:db8::/48']);
  assert.throws(() => parseSource('x', { name: 't', format: 'xml' }), /unknown format/);
});

test('the file names are the ones edge/geo opens', async () => {
  const go = await readFile(join(root, 'edge/geo/geo.go'), 'utf8');
  const opened = [...go.matchAll(/^\t\w+File\s+= "([^"]+)"$/gm)].map(m => m[1]).sort();
  const cfg = await realConfig();
  const written = [...cfg.databases.files.map(f => f.file), ...cfg.lists.map(l => l.file)].sort();
  assert.equal(opened.length, 6);
  // The edge would read a vpn.txt, and the job writes none: no VPN list with a licence that allows this use is known.
  assert.deepEqual(written, opened.filter(f => f !== 'vpn.txt'));
  // The credit the job prints is the one the edge puts in geo.source.
  assert.ok(go.includes(`"${cfg.databases.credit}, "`));
  assert.ok(go.includes(`"${cfg.databases.creditUrl}"`));
});

test('every source is https, says whose it is, and the databases are CC BY 4.0', async () => {
  const cfg = await realConfig();
  assert.equal(cfg.databases.licence, 'CC BY 4.0');
  for (const f of cfg.databases.files) assert.match(f.url, /^https:\/\/download\.db-ip\.com\/free\/dbip-(city|asn)-lite-\{month\}\.mmdb\.gz$/);
  for (const l of cfg.lists) for (const s of l.sources) {
    assert.match(s.url, /^https:\/\//, s.name);
    assert.ok(s.terms && s.name && s.min > 1, s.name);
  }
  // Each list comes from the party it describes, published for sites to use. A list with no licence or terms is not taken.
  const hosts = cfg.lists.flatMap(l => l.sources.map(s => new URL(s.url).host)).sort();
  assert.deepEqual(hosts, ['check.torproject.org', 'ip-ranges.amazonaws.com', 'mask-api.icloud.com', 'www.gstatic.com']);
  // The README carries the credit for every source, so the page can print it.
  const readme = await readFile(join(here, '../README.md'), 'utf8');
  for (const l of cfg.lists) for (const s of l.sources) assert.ok(readme.includes(s.name), `README does not credit ${s.name}`);
  assert.ok(readme.includes(cfg.databases.credit) && readme.includes(cfg.databases.creditUrl));
});

test("the workflow uses only GitHub's own actions, each pinned to a commit", async () => {
  const yml = await readFile(join(root, '.github/workflows/geo-refresh.yml'), 'utf8');
  const uses = yml.split('\n').filter(l => /^\s*(-\s+)?uses:/.test(l)).map(l => l.replace(/^\s*(-\s+)?uses:\s*/, '').replace(/\s+#.*$/, '').trim());
  assert.ok(uses.length >= 4, 'checkout, setup-node, upload-artifact and download-artifact');
  for (const u of uses) assert.match(u, /^actions\/[a-z0-9-]+@[0-9a-f]{40}$/, u);
  assert.match(yml, /node jobs\/geo-refresh\/refresh\.mjs/);
});

test('the workflow uploads to the folder the VM copies GEO_DIR from, and only the upload job gets a Google token', async () => {
  const yml = await readFile(join(root, '.github/workflows/geo-refresh.yml'), 'utf8');
  const deploy = await readFile(join(root, 'infra/files/miiror-deploy.sh'), 'utf8');
  const startup = await readFile(join(root, 'infra/files/startup.sh.tftpl'), 'utf8');
  // miiror-deploy copies datasets/geo/ in the bucket to <root>/datasets/geo, which is where the edge reads.
  assert.match(deploy, /rsync .*"\$src\/datasets\/geo" "\$root\/datasets\/geo"/);
  assert.match(startup, /^GEO_DIR=\/opt\/miiror\/datasets\/geo$/m);
  const dests = [...yml.matchAll(/gs:\/\/\$BUCKET\/(\S+?)\/\$f/g)].map(m => m[1]);
  assert.ok(dests.length >= 1);
  for (const d of dests) assert.equal(d, 'datasets/geo');
  // Every file the job writes is in the upload, and _meta.json goes last.
  const cfg = await realConfig();
  const list = yml.match(/for f in ([^;]+); do/)[1].trim().split(/\s+/);
  assert.deepEqual(list.slice(0, -1).sort(), [...cfg.databases.files.map(f => f.file), ...cfg.lists.map(l => l.file)].sort());
  assert.equal(list.at(-1), '_meta.json');
  // The job that runs this repo's code and its packages has no id-token permission.
  const [build, upload] = yml.split(/^  upload:$/m);
  assert.ok(upload, 'an upload job');
  assert.doesNotMatch(build, /id-token/);
  assert.match(upload, /id-token: write/);
  // It runs none of the repo's packages. The one file it takes from the repo is the upload script.
  assert.doesNotMatch(upload, /pnpm|node /);
  assert.equal([...upload.matchAll(/actions\/checkout@/g)].length, 1);
  assert.match(upload, /sparse-checkout: tools\/gcs-put\.sh\n\s+sparse-checkout-cone-mode: false/);
  // The datasets account can't read objects, so nothing here may read the destination first.
  assert.doesNotMatch(yml.split('\n').filter(l => !/^\s*#/.test(l)).join('\n'), /gcloud storage|gsutil/);
  assert.match(upload, /tools\/gcs-put\.sh" --replace "\$f" "gs:\/\/\$BUCKET\/datasets\/geo\/\$f"/);
  assert.match(upload, /sha256sum --check/);
});

test('tests name documentation addresses only', async () => {
  const DOC4 = /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$/;
  for (const f of await readdir(here)) {
    if (!f.endsWith('.mjs')) continue;
    const src = await readFile(join(here, f), 'utf8');
    for (const m of src.matchAll(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g)) assert.match(m[0], DOC4, `${f}: ${m[0]}`);
    for (const m of src.matchAll(/'([0-9a-fA-F]{1,4}:[0-9a-fA-F:]+)[/%']/g)) assert.match(m[1].toLowerCase(), /^2001:db8:/, `${f}: ${m[1]}`);
  }
});

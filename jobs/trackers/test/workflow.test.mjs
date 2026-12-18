import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const run = promisify(execFile);

test("the workflow uses only GitHub's own actions, each pinned to a commit", async () => {
  const yml = await readFile(join(root, '.github/workflows/trackers.yml'), 'utf8');
  const uses = yml.split('\n').filter(l => /^\s*(-\s+)?uses:/.test(l)).map(l => l.replace(/^\s*(-\s+)?uses:\s*/, '').replace(/\s+#.*$/, '').trim());
  assert.ok(uses.length >= 3, 'checkout, setup-node and upload-artifact');
  for (const u of uses) assert.match(u, /^actions\/[a-z0-9-]+@[0-9a-f]{40}$/, u);
  // The location database is the one download the build script does not fetch itself. Its hash must reach step 2.
  assert.match(yml, /locate\.mjs --mmdb "\$RUNNER_TEMP\/geo\.mmdb" --mmdb-sha256 "\$GEO_MMDB_SHA256"/);
  assert.match(yml, /curl [^\n]*--proto '=https'/);
  assert.match((await readFile(join(root, 'package.json'), 'utf8')), /"packageManager": "pnpm@\d+\.\d+\.\d+\+sha512\.[0-9a-f]{128}"/);
});

test('step 2 stops before it parses a location database with a missing or wrong hash', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mmdb-'));
  t.after(() => rm(dir, { recursive: true }));
  const mmdb = join(dir, 'geo.mmdb');
  await writeFile(mmdb, 'not a database');
  const locate = join(root, 'jobs/trackers/locate.mjs');
  const env = { ...process.env, MIIROR_GEO_MMDB: '', MIIROR_GEO_MMDB_SHA256: '' };
  const fails = async (extra, re) => {
    const e = await run(process.execPath, [locate, '--mmdb', mmdb, '--out', join(dir, 'out'), ...extra], { env }).then(() => null, e => e);
    assert.ok(e, 'should exit non-zero');
    assert.equal(e.code, 1);
    assert.match(e.stderr, re);
  };
  await fails([], /--mmdb-sha256/);
  await fails(['--mmdb-sha256', 'f'.repeat(64)], /location database: sha256 is [0-9a-f]{64}, pinned f{64}/);
  await fails(['--mmdb-sha256', 'nope'], /no SHA-256 pin/);
  assert.deepEqual(await readdir(dir), ['geo.mmdb']); // nothing was written
});

test('fixtures hold only .example domains and documentation addresses', async () => {
  const dir = join(root, 'jobs/trackers/test');
  const texts = [];
  for (const f of await readdir(join(dir, 'fixture'))) if (!f.endsWith('.md')) texts.push([f, await readFile(join(dir, 'fixture', f), 'utf8')]);
  for (const [f, text] of texts) {
    for (const m of text.matchAll(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/g)) {
      if (/^\d+(\.\d+)*$/.test(m[0]) || /\.(csv|sql)$/.test(m[0])) continue;
      assert.match(m[0], /\.example$/, `${f}: ${m[0]}`);
    }
  }
  const DOC4 = /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$/;
  for (const f of await readdir(dir)) {
    if (!f.endsWith('.mjs')) continue;
    const src = await readFile(join(dir, f), 'utf8');
    for (const m of src.matchAll(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g)) assert.match(m[0], DOC4, `${f}: ${m[0]}`);
    for (const m of src.matchAll(/'([0-9a-f]{1,4}:[0-9a-f:]+)'/g)) assert.match(m[1], /^2001:db8:/, `${f}: ${m[1]}`);
  }
});

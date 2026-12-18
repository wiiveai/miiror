import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page, type Request } from '@playwright/test';
import { fixtureArchive } from '../scripts/fixture-map';
import { tileKm } from '../src/map/geo';
import { openArchive } from '../src/map/pmtiles';

// Section 02's real map. The dev server answers /data/map/streets.pmtiles with a made-up archive, by byte range, like the edge.

const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../fixtures/readout.json', import.meta.url)), 'utf8'));
const MAP = '/data/map/streets.pmtiles';
const { tcp: _tcp, ...noTcp } = fixture;

const readoutIs = (page: Page, readout: unknown) => page.route('**/api/readout', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(readout) }));
const enter = async (page: Page) => {
  await page.goto('/');
  await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
  await page.locator('#s2').evaluate((el) => el.scrollIntoView({ block: 'start' }));
};
const canvas = (page: Page) => page.locator('#s2 canvas.realmap');
/** The circle's width on the page, in km: its pixels times the map's scale. */
const ringKm = (page: Page) => page.evaluate(() => {
  const c = document.querySelector<HTMLCanvasElement>('#s2 canvas.realmap')!;
  return document.querySelector<HTMLElement>('#ring')!.getBoundingClientRect().width * Number(c.dataset.kmPerPx);
});
const ranges = (requests: Request[]) => requests.filter((r) => new URL(r.url()).pathname === MAP).map((r) => r.headers().range ?? 'none');

/** Which tile each byte range of the fixture archive holds, worked out here in Node, apart from the page. */
async function tilesByRange(z: number, lat: number, lon: number): Promise<Map<string, { x: number; y: number }>> {
  const archive = fixtureArchive(), out = new Map<string, { x: number; y: number }>();
  let last = '';
  const a = await openArchive(async (from, length) => { last = `bytes=${from}-${from + length - 1}`; return archive.subarray(from, from + length); });
  const n = 2 ** z, cx = Math.floor(((lon + 180) / 360) * n), s = Math.sin((lat * Math.PI) / 180), cy = Math.floor((.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n);
  for (let x = cx - 12; x <= cx + 12; x++) for (let y = cy - 12; y <= cy + 12; y++) if (await a.tile(z, x, y)) out.set(last, { x, y });
  return out;
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`draws streets from our own tiles at ${viewport.width} wide, and asks no other host`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const requests: Request[] = [];
    page.on('request', (r) => requests.push(r));
    await enter(page);
    await expect(canvas(page)).toHaveClass(/on/);
    await expect(page.locator('#mapSrc')).toBeVisible();
    await expect(canvas(page)).toHaveAttribute('data-z', '10');
    const asked = ranges(requests);
    expect(asked[0]).toBe('bytes=0-16383');
    expect(asked.every((r) => /^bytes=\d+-\d+$/.test(r))).toBe(true);
    expect(asked.length).toBeLessThanOrEqual(17);
    const origin = new URL(page.url()).origin;
    expect(requests.map((r) => r.url()).filter((u) => !u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:') && !/^https:\/\/[0-9a-f]{40}\.d\.localhost\/x$/.test(u))).toEqual([]);
    for (const r of requests.filter((q) => new URL(q.url()).pathname === MAP)) {
      expect(r.method()).toBe('GET');
      expect(new URL(r.url()).search).toBe('');
      expect(r.headers().cookie).toBeUndefined();
      expect(r.headers().referer ?? '').toBe('');
    }
    // Something is drawn: lit pixels on the canvas.
    await expect.poll(() => canvas(page).evaluate((c: HTMLCanvasElement) => {
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      let lit = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) lit++;
      return lit;
    })).toBeGreaterThan(2000);
  });
}

test('asks for tiles at least 20 km across, even when the network circle is 1 km', async ({ page }) => {
  await readoutIs(page, { ...noTcp, geo: { ...fixture.geo, radiusKm: 1 } });
  const requests: Request[] = [];
  page.on('request', (r) => requests.push(r));
  await enter(page);
  await expect(canvas(page)).toHaveClass(/on/);
  const z = Number(await canvas(page).getAttribute('data-z'));
  const byRange = await tilesByRange(z, fixture.geo.lat, fixture.geo.lon);
  const tiles = ranges(requests).slice(1).map((r) => byRange.get(r));
  expect(tiles.length).toBeGreaterThan(0);
  expect(tiles.every(Boolean)).toBe(true);
  const xs = tiles.map((t) => t!.x), ys = tiles.map((t) => t!.y), km = tileKm(z, fixture.geo.lat);
  expect((Math.max(...xs) - Math.min(...xs) + 1) * km).toBeGreaterThanOrEqual(20);
  expect((Math.max(...ys) - Math.min(...ys) + 1) * km).toBeGreaterThanOrEqual(20);
});

test('draws the circle to scale: the readout radius first', async ({ page }) => {
  await page.route('**/t/*', (route) => route.abort());
  await readoutIs(page, noTcp);
  await enter(page);
  await expect(canvas(page)).toHaveClass(/on/);
  await expect(page.locator('#ringLabel')).toHaveText('± 20 km');
  await expect.poll(() => ringKm(page), { timeout: 20000 }).toBeCloseTo(40, 0);
});

test('draws the circle to scale: then the timing result', async ({ page }) => {
  const wide = fixtureArchive(41.26, -95.86, 0, { lat: 38, lon: 45, zMax: 6 });
  await readoutIs(page, { ...noTcp, geo: { ...fixture.geo, lat: 41.26, lon: -95.86, radiusKm: 1400 } });
  // Iowa answers inside the page, in no time at all, so the result doesn't hang on how busy the test machine is.
  await page.addInitScript(() => {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => (String(input).endsWith('/t/us-central1') ? Promise.resolve(new Response(null, { status: 204 })) : real(input, init));
  });
  await page.route(`**${MAP}`, async (route) => {
    // The fixture archive is cut around the fixture city. This test's circle is 2,800 km wide around Iowa, so cut one there.
    const archive = wide, m = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range ?? '')!;
    const from = Number(m[1]), to = Math.min(Number(m[2]), archive.length - 1);
    await route.fulfill({ status: 206, headers: { 'Content-Range': `bytes ${from}-${to}/${archive.length}` }, body: archive.subarray(from, to + 1) });
  });
  await enter(page);
  await expect(canvas(page)).toHaveClass(/on/);
  await expect(page.locator('#regionOut')).toHaveText(/^Where they overlap is a circle about [\d,]+ km wide\.$/, { timeout: 15000 });
  const km = Number((await page.locator('#regionOut').textContent())!.replace(/[^\d]/g, ''));
  expect(km).toBeLessThan(2800);
  await expect.poll(async () => Math.abs(await ringKm(page) / km - 1), { timeout: 20000 }).toBeLessThan(.02);
});

/** Presses the button with the browser set to answer with this position, and returns every request made after the press. */
async function showExactly(page: Page, latitude: number, longitude: number): Promise<string[]> {
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude, longitude, accuracy: 12 });
  await page.route('**/t/*', (route) => route.abort());
  await readoutIs(page, noTcp);
  await enter(page);
  await expect(canvas(page)).toHaveClass(/on/);
  await expect.poll(() => ringKm(page), { timeout: 20000 }).toBeCloseTo(40, 0);
  await page.waitForLoadState('networkidle');
  const after: string[] = [];
  page.on('request', (r) => after.push([r.method(), r.url(), JSON.stringify(r.headers()), r.postData() ?? ''].join(' ')));
  await page.locator('#geoBtn').click();
  await expect(page.locator('#ringLabel')).toHaveText('± 12 m');
  await expect(page.locator('#pin')).toHaveClass(/on/);
  await expect(canvas(page)).toHaveAttribute('data-fine', /^\d+$/);
  await page.waitForTimeout(700);
  return after;
}

test('"Show me exactly" draws the pin in the browser, and no request after the click carries the position', async ({ browser }) => {
  // The page runs twice here, once per position.
  test.setTimeout(90000);
  const here = { lat: 32.8037, lon: -96.7512 }, there = { lat: 32.6954, lon: -96.9128 };
  const run = async (at: { lat: number; lon: number }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } }), page = await context.newPage();
    const after = await showExactly(page, at.lat, at.lon);
    await expect(canvas(page)).toHaveClass(/on/);
    await expect(page.locator('#geoMsg')).toHaveText(/^There you are, [\d.]+ seconds after you said yes\. This position stays in this tab\.$/);
    // The map moved to the position: the scale is now a few km across the stage, and the canvas still draws.
    await expect.poll(async () => Number(await canvas(page).getAttribute("data-km-per-px")), { timeout: 20000 }).toBeLessThan(.01);
    // Nothing on the page carries the position either: no attribute, no text.
    const html = await page.content();
    await context.close();
    return { after, html };
  };
  const a = await run(here), b = await run(there);
  for (const [at, got] of [[here, a], [there, b]] as const) {
    for (const n of [at.lat, Math.abs(at.lon)]) {
      for (const needle of [n.toFixed(4), n.toFixed(3), n.toFixed(4).replace('.', ''), String(Math.round(n * 1e6)).slice(0, 7)]) {
        expect(got.after.filter((r) => r.includes(needle)), needle).toEqual([]);
        expect(got.html.includes(needle), needle).toBe(false);
      }
    }
  }
  // The press asks for finer tiles of the whole network circle. 2 different positions, the same requests.
  const maps = (after: string[]) => after.filter((r) => r.includes(MAP)).map((r) => /"range":"([^"]+)"/.exec(r)?.[1]).sort();
  expect(maps(a.after).length).toBeGreaterThan(8);
  expect(maps(a.after)).toEqual(maps(b.after));
  expect(a.after.filter((r) => !r.includes(MAP))).toEqual([]);
});

test('on no: "Good call." and the circle stays', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = (_ok, no) => { setTimeout(() => no?.({ code: 1, message: 'denied', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError), 50); };
  });
  await page.route('**/t/*', (route) => route.abort());
  await readoutIs(page, noTcp);
  await enter(page);
  await expect(canvas(page)).toHaveClass(/on/);
  await expect.poll(() => ringKm(page), { timeout: 20000 }).toBeCloseTo(40, 0);
  await page.locator('#geoBtn').click();
  await expect(page.locator('#geoMsg')).toHaveText('Good call. We still have you to about 20 km.');
  await page.waitForTimeout(600);
  await expect(page.locator('#ring')).toHaveClass(/on/);
  await expect(page.locator('#ringLabel')).toHaveText('± 20 km');
  await expect(page.locator('#pin')).not.toHaveClass(/on/);
  await expect(canvas(page)).toHaveClass(/on/);
  expect(await ringKm(page)).toBeCloseTo(40, 0);
});

for (const [name, answer] of [
  ['a 404', { status: 404, body: '404 page not found\n' }],
  ['a page instead of an archive', { status: 206, body: '<!doctype html><title>miiror</title>' }],
  ['the whole file with no range', { status: 200, body: 'PMTiles' }],
] as const) {
  test(`keeps the particle streets when the tiles answer with ${name}`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.route(`**${MAP}`, (route) => route.fulfill(answer));
    await page.route('**/t/*', (route) => route.abort());
    await readoutIs(page, noTcp);
    await enter(page);
    await expect(page.locator('#ring')).toHaveClass(/on/);
    await expect(page.locator('#ringLabel')).toHaveText('± 20 km');
    await page.waitForTimeout(800);
    await expect(canvas(page)).not.toHaveClass(/on/);
    await expect(page.locator('#mapSrc')).toBeHidden();
    // The made-up map's own ring: .95 of the stage unit, which is .42 of the stage's shorter side.
    const want = await page.locator('#s2 .stage').evaluate((s) => Math.min(s.clientWidth, s.clientHeight) * .42 * .95 * 2);
    await expect.poll(async () => Math.abs((await page.locator('#ring').boundingBox())!.width / want - 1), { timeout: 20000 }).toBeLessThan(.01);
    expect(errors).toEqual([]);
  });
}

test('steps aside when one tile is missing, after the archive opened', async ({ page }) => {
  let n = 0;
  await page.route(`**${MAP}`, (route) => (n++ === 3 ? route.abort() : route.fallback()));
  await enter(page);
  await expect(page.locator('#ring')).toHaveClass(/on/);
  await page.waitForTimeout(800);
  await expect(canvas(page)).not.toHaveClass(/on/);
});

test('steps aside when the position is off the tiles, and asks for no tile there', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 0, longitude: 0, accuracy: 12 });
  await enter(page);
  await expect(canvas(page)).toHaveClass(/on/);
  await page.waitForLoadState('networkidle');
  const before = await canvas(page).getAttribute('data-tiles');
  await page.locator('#geoBtn').click();
  await expect(page.locator('#ringLabel')).toHaveText('± 12 m');
  await expect(page.locator('#pin')).toHaveClass(/on/);
  await expect(canvas(page)).not.toHaveClass(/on/);
  await expect(page.locator('#mapSrc')).toBeHidden();
  expect(await canvas(page).getAttribute('data-tiles')).toBe(before);
});

test('asks for no tile when the network circle is too wide for a flat map', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (r) => { if (new URL(r.url()).pathname === MAP) asked.push(r.url()); });
  await readoutIs(page, { ...noTcp, geo: { ...fixture.geo, radiusKm: 1600 } });
  await enter(page);
  await expect(page.locator('#ring')).toHaveClass(/on/);
  await page.waitForTimeout(500);
  expect(asked).toEqual([]);
  expect(await canvas(page).count()).toBe(0);
});

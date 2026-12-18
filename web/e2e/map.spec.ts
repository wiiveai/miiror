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
    // 1 request for the header and directory, then 1 per tile: 16 tiles at most to draw the circle.
    const first = Number(await canvas(page).getAttribute('data-tiles'));
    expect(first).toBeLessThanOrEqual(16);
    // The finer tiles wait until the button is on screen.
    await page.locator('#geoBtn').scrollIntoViewIfNeeded();
    await expect(canvas(page)).toHaveAttribute('data-fine', /^\d+$/, { timeout: 15000 });
    const fine = Number(await canvas(page).getAttribute('data-fine'));
    expect(fine).toBeLessThanOrEqual(49);
    await page.waitForLoadState('networkidle');
    const asked = ranges(requests);
    expect(asked[0]).toBe('bytes=0-16383');
    expect(asked.every((r) => /^bytes=\d+-\d+$/.test(r))).toBe(true);
    expect(asked).toHaveLength(1 + first + fine);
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
  await expect(canvas(page)).toHaveAttribute('data-fine', /^\d+$/, { timeout: 15000 });
  await page.waitForLoadState('networkidle');
  const first = Number(await canvas(page).getAttribute('data-tiles')), asked = ranges(requests).slice(1);
  // Both sets: the tiles the circle is drawn on, and the finer ones for the pin.
  for (const [attr, set] of [['data-z', asked.slice(0, first)], ['data-fine-z', asked.slice(first)]] as const) {
    const z = Number(await canvas(page).getAttribute(attr));
    const byRange = await tilesByRange(z, fixture.geo.lat, fixture.geo.lon);
    const tiles = set.map((r) => byRange.get(r));
    expect(tiles.length, attr).toBeGreaterThan(0);
    expect(tiles.every(Boolean), attr).toBe(true);
    const xs = tiles.map((t) => t!.x), ys = tiles.map((t) => t!.y), km = tileKm(z, fixture.geo.lat);
    expect((Math.max(...xs) - Math.min(...xs) + 1) * km, attr).toBeGreaterThanOrEqual(20);
    expect((Math.max(...ys) - Math.min(...ys) + 1) * km, attr).toBeGreaterThanOrEqual(20);
  }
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

/** Presses the button with the browser set to answer with this position. Returns the map's requests before the press and every request after it. */
async function showExactly(page: Page, latitude: number, longitude: number): Promise<{ before: string[]; after: string[] }> {
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation({ latitude, longitude, accuracy: 12 });
  await page.route('**/t/*', (route) => route.abort());
  await readoutIs(page, noTcp);
  const before: Request[] = [], after: string[] = [];
  let pressed = false;
  page.on('request', (r) => { if (pressed) after.push([r.method(), r.url(), JSON.stringify(r.headers()), r.postData() ?? ''].join(' ')); else before.push(r); });
  await enter(page);
  await expect(canvas(page)).toHaveClass(/on/);
  await expect.poll(() => ringKm(page), { timeout: 20000 }).toBeCloseTo(40, 0);
  // The button is on screen, so the finer tiles of the network circle come without a press.
  await expect(canvas(page)).toHaveAttribute('data-fine', /^\d+$/, { timeout: 15000 });
  await page.waitForLoadState('networkidle');
  pressed = true;
  await page.locator('#geoBtn').click();
  await expect(page.locator('#ringLabel')).toHaveText('± 12 m');
  await expect(page.locator('#pin')).toHaveClass(/on/);
  await page.waitForTimeout(1000);
  return { before: ranges(before), after };
}

test('"Show me exactly" draws the pin in the browser, and no request at all follows the click', async ({ browser }) => {
  // The page runs twice here, once per position.
  test.setTimeout(90000);
  const here = { lat: 32.8037, lon: -96.7512 }, there = { lat: 32.6954, lon: -96.9128 };
  const run = async (at: { lat: number; lon: number }) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } }), page = await context.newPage();
    const { before, after } = await showExactly(page, at.lat, at.lon);
    await expect(canvas(page)).toHaveClass(/on/);
    await expect(page.locator('#geoMsg')).toHaveText(/^There you are, [\d.]+ seconds after you said yes\. This position stays in this tab\.$/);
    // The map moved to the position: the scale is now a few km across the stage, and the canvas still draws.
    await expect.poll(async () => Number(await canvas(page).getAttribute("data-km-per-px")), { timeout: 20000 }).toBeLessThan(.01);
    // Nothing on the page carries the position either: no attribute, no text.
    const html = await page.content();
    await context.close();
    return { before, after, html };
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
  // Not one request after the press, wherever the visitor is.
  expect(a.after).toEqual([]);
  expect(b.after).toEqual([]);
  // Every tile was asked for before it, from the network circle alone: 2 positions, the same byte ranges.
  expect(a.before.length).toBeGreaterThan(30);
  expect([...a.before].sort()).toEqual([...b.before].sort());
});

test('a press while the tiles are still on their way stops the map from asking for more', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 32.8037, longitude: -96.7512, accuracy: 12 });
  await page.route('**/t/*', (route) => route.abort());
  await readoutIs(page, noTcp);
  // The archive's first 16 KB take 1.5 seconds to arrive.
  await page.route(`**${MAP}`, async (route) => { await new Promise((done) => setTimeout(done, 1500)); await route.fallback(); });
  const asked: string[] = [];
  page.on('request', (r) => { if (new URL(r.url()).pathname === MAP) asked.push(r.headers().range ?? 'none'); });
  await enter(page);
  await expect.poll(() => asked).toEqual(['bytes=0-16383']);
  await page.locator('#geoBtn').click();
  await expect(page.locator('#ringLabel')).toHaveText('± 12 m');
  await expect(page.locator('#pin')).toHaveClass(/on/);
  await page.waitForTimeout(2500);
  // The header came back after the press. No tile was asked for, and the particle streets stayed.
  expect(asked).toEqual(['bytes=0-16383']);
  await expect(canvas(page)).not.toHaveClass(/on/);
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

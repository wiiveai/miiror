import { expect, test } from '@playwright/test';
import fixture from '../fixtures/readout.json' with { type: 'json' };
import { load, tour, watchErrors } from './lib';

// WII-6824: the page works with the readout absent, partial, malformed and out of range. The row is hidden, nothing throws.

test.use({ viewport: { width: 1440, height: 900 } });

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: typeof body === 'string' ? body : JSON.stringify(body) });
/** Text that must never reach the page, whatever the edge sends. */
const NONSENSE = /undefined|NaN|Infinity|\[object|-\d+(\.\d+)? (km|ms|hops|hours?)\b|(^|[^.\d])0 (km|ms|hops?|hours?)\b|\b1 hops\b|null/;

const BODIES: [name: string, fulfil: ReturnType<typeof json> | 'abort' | 'hang'][] = [
  ['a network error', 'abort'],
  ['an edge that never answers', 'hang'],
  ['an HTML error page with status 200', { status: 200, contentType: 'text/html', body: '<!doctype html><title>502</title>' }],
  ['an empty body', { status: 200, contentType: 'application/json', body: '' }],
  ['truncated JSON', json('{"v":1,"ms":3.2,"geo":{"city":"Dal')],
  ['JSON null', json('null')],
  ['an array', json([fixture])],
  ['another version', json({ ...fixture, v: 2 })],
  ['every field the wrong type', json({ v: 1, ms: 1, ip: 7, geo: [], network: 'x', anonymizer: null, tls: 1, h2: false, tcp: 'fast', dns: [], headers: 3, logTtlHours: {} })],
  ['every leaf the wrong type', json({ v: 1, ms: 1, ip: { masked: {}, version: '4' }, geo: { city: 1, lat: '32', lon: [], radiusKm: '20', source: 5 }, network: { owner: [], kind: 1 }, tls: { claimed: {}, match: 'yes', ja4: 9 }, tcp: { hops: '6', rttMs: null, distanceKm: {} }, dns: { provider: 4 }, logTtlHours: '24' })],
];

for (const [name, fulfil] of BODIES) {
  test(`${name}: the page runs on what the browser gives it`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.route('**/api/readout', (route) => (fulfil === 'abort' ? route.abort() : fulfil === 'hang' ? undefined : route.fulfill(fulfil)));
    // A silent edge costs the 2.5 s the request is allowed, then the page carries on without it.
    await load(page, 15_000);
    await tour(page, 150);
    const keys = await page.locator('#log .k').allTextContents();
    expect(keys[0]).toBe('time zone');
    expect(keys).toContain('device ID');
    for (const sel of ['#stepNet', '#netSrc']) await expect(page.locator(sel)).toBeHidden();
    // Step 2 shows what the browser timed itself, so it can still be there. What the edge measured is not.
    for (const sel of ['#timeMsg', '#pings']) await expect(page.locator(sel)).toHaveText('');
    await expect(page.locator('#stepGeo')).toBeVisible();
    await expect(page.locator('#vpn')).toContainText('Your clock says');
    await expect(page.locator('#logTtl')).toHaveText("Our server keeps daily totals, like how many visits, with nothing about you in them. Everything else on this page ran in your browser, and it's gone when you close the tab.");
    await expect(page.locator('#ringLabel')).toHaveText(RING_OR_NOTHING);
    expect(await page.locator('#says li').count()).toBeGreaterThanOrEqual(3);
    await expect(page.locator('#devid')).not.toBeEmpty();
    expect(await page.locator('main').innerText()).not.toMatch(NONSENSE);
    expect(errors).toEqual([]);
  });
}

/** The browser's own region timing can still draw a ring when the readout gives none. What it must never draw is a ring from a bad number. */
const RING_OR_NOTHING = /^(± [1-9][\d,]* km)?$/;

test('numbers out of range hide their own row and leave the rest', async ({ page }) => {
  const errors = watchErrors(page);
  await page.route('**/api/readout', (route) => route.fulfill(json({
    ...fixture,
    geo: { ...fixture.geo, radiusKm: -20, lat: 123.4, lon: -96.8 },
    tcp: { os: 'macOS', hops: 0, rttMs: -4, distanceKm: 0 },
    logTtlHours: -1,
  })));
  await load(page);
  await tour(page, 150);
  for (const sel of ['#stepNet']) await expect(page.locator(sel)).toBeHidden();
  for (const sel of ['#timeMsg', '#pings']) await expect(page.locator(sel)).toHaveText('');
  await expect(page.locator('#ringLabel')).toHaveText(RING_OR_NOTHING);
  await expect(page.locator('#logTtl')).not.toContainText('hour');
  // What was in range still shows.
  await expect(page.locator('#log')).toContainText('203.0.113.');
  await expect(page.locator('#vpn')).toContainText('Your network says Dallas, United States.');
  await expect(page.locator('#says')).toContainText("You're on Example Corp's network.");
  expect(await page.locator('main').innerText()).not.toMatch(NONSENSE);
  expect(await page.locator('footer').innerText()).not.toMatch(NONSENSE);
  expect(errors).toEqual([]);
});

test('a partial readout shows the rows it can fill', async ({ page }) => {
  const errors = watchErrors(page);
  await page.route('**/api/readout', (route) => route.fulfill(json({ v: 1, ms: 1, tcp: { hops: 9 }, geo: { radiusKm: 0.4, source: 'fixture location database, 2026-12' }, tls: { claimed: 'Chrome 131' } })));
  await load(page);
  await tour(page, 150);
  await expect(page.locator('#stepNet')).toContainText("It's about 0.8 km wide.");
  await expect(page.locator('#timeMsg')).toHaveText('');
  await expect(page.locator('#pings')).toHaveText('');
  expect(await page.locator('#log .k').allTextContents()).not.toContain('handshake');
  expect(await page.locator('main').innerText()).not.toMatch(NONSENSE);
  expect(errors).toEqual([]);
});

test('a place with no dataset named for it is not shown', async ({ page }) => {
  const { source: _, ...geo } = fixture.geo;
  await page.route('**/api/readout', (route) => route.fulfill(json({ ...fixture, geo })));
  await load(page);
  await expect(page.locator('#stepNet')).toBeHidden();
  await expect(page.locator('#vpn')).not.toContainText('Dallas');
});

test('markup from the edge is shown as text, never run', async ({ page }) => {
  const errors = watchErrors(page);
  const xss = '<img src=x onerror="window.__xss=1">';
  await page.route('**/api/readout', (route) => route.fulfill(json({
    ...fixture, ip: { masked: xss }, geo: { ...fixture.geo, city: xss, source: xss }, network: { owner: xss, kind: 'company' }, dns: { provider: xss },
    tls: { claimed: xss, real: xss, match: false, ja4: xss },
  })));
  await load(page);
  await tour(page, 150);
  await expect(page.locator('#says')).toContainText('<img src=x');
  expect(await page.locator('main img, footer img').count()).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  expect(errors).toEqual([]);
});

test('the hop count is labelled a guess, and "permissions asked" counts the prompt', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 0, longitude: 0, accuracy: 12 });
  await load(page);
  await expect(page.locator('#permN')).toHaveText('0');
  await page.locator('#s2').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(page.locator('#pings')).toHaveText(/6 hops, a guess/);
  await page.locator('#geoBtn').click();
  await expect(page.locator('#permN')).toHaveText('1');
});

test('numbers too small to print hide their row instead of showing "0 km"', async ({ page }) => {
  await page.route('**/api/readout', (route) => route.fulfill(json({ ...fixture, geo: { ...fixture.geo, radiusKm: .02 }, tcp: { hops: 1, rttMs: .04, distanceKm: .01 } })));
  await load(page);
  await tour(page, 150);
  await expect(page.locator('#stepNet')).toBeHidden();
  for (const sel of ['#timeMsg', '#pings']) await expect(page.locator(sel)).toHaveText('');
  await expect(page.locator('#ringLabel')).toHaveText(RING_OR_NOTHING);
  expect(await page.locator('main').innerText()).not.toMatch(NONSENSE);
});

test('once the browser has answered, the coarser steps never draw over the exact ring', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 0, longitude: 0, accuracy: 12 });
  await load(page);
  // Pressed before section 02 is entered: its network step and, 1.8 s later, its timing step are still to come.
  await page.locator('#geoBtn').evaluate((el: HTMLElement) => el.click());
  await expect(page.locator('#ringLabel')).toHaveText('± 12 m');
  await page.locator('#s2').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.mouse.wheel(0, 300);
  await expect(page.locator('#stepNet')).toHaveClass(/on/);
  await expect(page.locator('#pings')).toHaveText(/ms round trip/, { timeout: 5000 });
  await page.waitForTimeout(300);
  await expect(page.locator('#ringLabel')).toHaveText('± 12 m');
});

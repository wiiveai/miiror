import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

// Section 02, step 2: the browser times the regions. The dev server stands in for them at /t/<region>.

const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../fixtures/readout.json', import.meta.url)), 'utf8'));
const pings = async (page: Page) => (await page.locator('#regionPings').textContent() ?? '').split(' · ').filter(Boolean);
const enter = async (page: Page) => {
  await page.goto('/');
  await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
  await page.locator('#s2').evaluate((el) => el.scrollIntoView({ block: 'start' }));
};

/** A network circle 38,000 km wide around Iowa and no server-side timing, with Iowa answering at once: the timings can beat it. */
async function wideCircle(page: Page) {
  const { tcp: _tcp, ...rest } = fixture;
  const readout = { ...rest, geo: { ...fixture.geo, lat: 41.26, lon: -95.86, radiusKm: 19000 } };
  await page.route('**/api/readout', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(readout) }));
  await page.route('**/t/us-central1', (route) => route.fulfill({ status: 204 }));
}

/** Answer times 100 ms apart, so the order of the list can't be changed by a busy machine. Nearest first. */
const SPACED = ['us-central1', 'us-east4', 'us-west1', 'europe-west1', 'europe-north1', 'asia-northeast1', 'asia-southeast1'];

test('times 3 requests to each of the 7 mapped regions and lists them slowest first', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (r) => { const p = new URL(r.url()).pathname; if (p.startsWith('/t/')) asked.push(p); });
  for (const [i, id] of SPACED.entries()) {
    await page.route(`**/t/${id}`, async (route) => { await new Promise((done) => setTimeout(done, 20 + i * 100)); await route.fulfill({ status: 204 }); });
  }
  await enter(page);
  await expect(page.locator('#regionMsg')).toHaveText('Your browser just timed 7 servers in different regions. The fast ones rule places out.');
  await expect.poll(() => pings(page)).toHaveLength(7);
  const list = await pings(page);
  expect(list[0]).toMatch(/^Singapore \d+ ms$/);
  expect(list[6]).toMatch(/^Iowa \d+ ms$/);
  // The fixture's circle is 20 km. No timing beats that, and the page says so.
  await expect(page.locator('#regionOut')).toHaveText(/^The closest, Iowa, answered in \d+ ms\. That only says you're within [\d,]+ km of it, so the circle stays\.$/);
  expect(asked).toHaveLength(21);
  expect(new Set(asked).size).toBe(7);
  expect(asked.filter((p) => /southamerica|australia/.test(p))).toEqual([]);
});

test('skips a region that fails and counts the ones that answered', async ({ page }) => {
  await page.route('**/t/europe-north1', (route) => route.abort());
  await page.route('**/t/asia-northeast1', (route) => route.fulfill({ status: 503 }));
  await enter(page);
  await expect(page.locator('#regionMsg')).toHaveText('Your browser just timed 5 servers in different regions. The fast ones rule places out.');
  await expect.poll(() => pings(page)).toHaveLength(5);
  expect((await pings(page)).join(' ')).not.toMatch(/Finland|Tokyo/);
});

test('shows nothing about regions when none answers', async ({ page }) => {
  await page.route('**/t/*', (route) => route.abort());
  await enter(page);
  await expect(page.locator('#stepNet')).toHaveClass(/on/);
  await page.waitForTimeout(600);
  await expect(page.locator('#regionMsg')).toHaveText('');
  await expect(page.locator('#regionPings')).toHaveText('');
});

test('shrinks the circle to what the timings allow', async ({ page }) => {
  await wideCircle(page);
  await enter(page);
  await expect(page.locator('#ringLabel')).toHaveText('± 19000 km');
  await expect(page.locator('#regionOut')).toHaveText(/^Where they overlap is a circle about [\d,]+ km wide\.$/);
  const label = await page.locator('#ringLabel').textContent();
  expect(label).toMatch(/^± \d+ km$/);
  expect(Number(label!.replace(/\D/g, ''))).toBeLessThan(19000);
});

test.describe('with reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('the list and the circle appear once, in their end state', async ({ page }) => {
    await wideCircle(page);
    await page.addInitScript(() => {
      // Every text the list ever holds, and every size the ring is ever given once the first line is up.
      const w = window as unknown as { __pings: string[]; __ring: string[] };
      w.__pings = []; w.__ring = [];
      addEventListener('DOMContentLoaded', () => {
        const box = document.querySelector('#regionPings')!, ring = document.querySelector<HTMLElement>('#ring')!;
        new MutationObserver(() => w.__pings.push(box.textContent ?? '')).observe(box, { childList: true, characterData: true, subtree: true });
        new MutationObserver(() => { if (box.textContent) w.__ring.push(ring.style.width); }).observe(ring, { attributes: true, attributeFilter: ['style'] });
      });
    });
    await enter(page);
    await expect(page.locator('#regionOut')).toHaveText(/^Where they overlap/);
    await page.waitForTimeout(700);
    const seen = await page.evaluate(() => { const w = window as unknown as { __pings: string[]; __ring: string[] }; return { __pings: w.__pings, __ring: w.__ring }; });
    // One write, with all 7: no list growing one at a time.
    expect(seen.__pings).toHaveLength(1);
    expect(seen.__pings[0].split(' · ')).toHaveLength(7);
    // The ring is one size from then on: no easing towards it.
    expect(new Set(seen.__ring).size).toBeLessThanOrEqual(1);
  });
});

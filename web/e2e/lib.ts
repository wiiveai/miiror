import { expect, type Page } from '@playwright/test';

export const SECTIONS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'];

/** Console errors and uncaught errors. A failed font or a 502 readout is the browser reporting a missing file, not the page breaking. */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
}

export async function load(page: Page, timeout = 8000): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#log .row.id')).toBeVisible({ timeout });
}

/** Scrolls every section through the middle of the screen, so each one is entered. */
export async function tour(page: Page, pause = 250): Promise<void> {
  for (const id of SECTIONS) {
    await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(pause);
  }
}

/** Opaque pixels on a 2D canvas. 0 means nothing was drawn. */
export const painted = (page: Page, sel: string): Promise<number> => page.locator(sel).evaluate((cv: HTMLCanvasElement) => {
  const c = cv.getContext('2d');
  if (!c || !cv.width || !cv.height) return -1;
  const d = c.getImageData(0, 0, cv.width, cv.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 8) n++;
  return n;
});

/** Every section shows what it's there to show, with the fixture readout. */
export async function expectAllData(page: Page): Promise<void> {
  await expect(page.locator('h1')).toBeVisible();
  expect(await page.locator('#log .row').count()).toBeGreaterThanOrEqual(8);
  await expect(page.locator('#log')).toContainText('203.0.113.');
  await expect(page.locator('#stepNet')).toContainText("It's about 40 km wide.");
  await expect(page.locator('#netSrc')).toContainText('fixture location database');
  await expect(page.locator('#stepTime')).toContainText('That\'s approximate.');
  await expect(page.locator('#pings')).toContainText('6 hops, a guess');
  await expect(page.locator('#route')).toContainText('The route to you');
  await expect(page.locator('#hops')).toContainText('Example Backbone');
  await expect(page.locator('#vpn')).toContainText('Your clock says');
  expect(await page.locator('#says li').count()).toBeGreaterThanOrEqual(4);
  await expect(page.locator('#says')).toContainText('Example DNS sees every site you visit.');
  await expect(page.locator('#devid')).toHaveText(/^[0-9A-F]{4}·[0-9A-F]{4}·[0-9A-F]{4}$/);
  expect(await page.locator('#kv tr').count()).toBeGreaterThanOrEqual(5);
  expect(await page.locator('#same li').count()).toBe(3);
  expect(await page.locator('#trk li').count()).toBeGreaterThanOrEqual(3);
  await expect(page.locator('#moments li').first()).toBeAttached();
  expect(await page.locator('#theirs li').count()).toBeGreaterThanOrEqual(8);
  await expect(page.locator('#logTtl')).toContainText('deleted within 24 hours');
  expect(await painted(page, '#card')).toBeGreaterThan(1000);
  expect(await painted(page, '#mini')).toBeGreaterThan(1000);
  // The map's ring and its label are drawn by the page, sized by the particle layer.
  await page.locator('#s2').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.mouse.wheel(0, 300);
  await expect(page.locator('#ringLabel')).toHaveClass(/on/);
  await expect(page.locator('#ringLabel')).toHaveText(/km/);
  await expect.poll(() => page.locator('#ring').evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(40);
}

/** Waits until two shots of the same area, 300 ms apart, are the same, and returns the shot. Fails if the area never settles. */
export async function settled(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<Buffer> {
  let last = await page.screenshot({ clip });
  await expect.poll(async () => {
    await page.waitForTimeout(300);
    const next = await page.screenshot({ clip }), same = next.equals(last);
    last = next;
    return same;
  }, { timeout: 12_000, intervals: [0] }).toBe(true);
  return last;
}

/** Anything wider than the viewport: the page's own scroll width, and every laid-out box. */
export const overflow = (page: Page): Promise<string[]> => page.evaluate(() => {
  const vw = document.documentElement.clientWidth, wide: string[] = [];
  if (document.documentElement.scrollWidth > vw) wide.push(`html scrollWidth ${document.documentElement.scrollWidth}`);
  for (const el of document.querySelectorAll<HTMLElement>('body *')) {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    if (!r.width || !r.height || cs.visibility === 'hidden' || cs.opacity === '0') continue;
    // The ad blocker check puts one box off screen for 600 ms on purpose (src/fingerprint/adblock.ts).
    if (el.classList.contains('adsbox')) continue;
    if (r.right > vw + 1 || r.left < -1) wide.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${el.className} ${Math.round(r.left)}..${Math.round(r.right)}`);
  }
  return wide;
});

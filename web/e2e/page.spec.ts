import { expect, test, type Page } from '@playwright/test';

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
];
const SECTIONS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'];

/** Collects everything the test must fail on: console errors, page errors, and requests that leave the dev server. */
function watch(page: Page, origin: string) {
  const errors: string[] = [], foreign: string[] = [], readouts: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.protocol === 'data:' || url.protocol === 'blob:') return;
    if (url.origin !== origin) foreign.push(r.url());
    if (url.pathname === '/api/readout') readouts.push(`${r.method()} ${url.pathname}${url.search}`);
  });
  return { errors, foreign, readouts };
}

/** Anything wider than the viewport, measured two ways: the page's own scroll width, and every laid-out box. */
async function overflow(page: Page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth, wide: string[] = [];
    if (document.documentElement.scrollWidth > vw) wide.push(`html scrollWidth ${document.documentElement.scrollWidth}`);
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === 'hidden' || cs.opacity === '0') continue;
      if (r.right > vw + 1 || r.left < -1) wide.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${el.className} ${Math.round(r.left)}..${Math.round(r.right)}`);
    }
    return wide;
  });
}

for (const vp of VIEWPORTS) {
  test.describe(`${vp.name} ${vp.width} x ${vp.height}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test('scrolls all 9 sections with no console error, no overflow and no request off the dev server', async ({ page, baseURL }) => {
      const seen = watch(page, new URL(baseURL!).origin);
      await page.goto('/');
      await expect(page.locator('#log .row.id')).toBeVisible();
      await expect(page.locator('main section')).toHaveCount(9);
      expect(await overflow(page), 'overflow at the top').toEqual([]);

      for (const id of SECTIONS) {
        await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await page.mouse.wheel(0, vp.height * .6);
        await expect(page.locator(`#${id} h1, #${id} h2`).first()).toBeAttached();
        await page.waitForTimeout(350);
        expect(await overflow(page), `overflow in ${id}`).toEqual([]);
      }
      await page.locator('footer').scrollIntoViewIfNeeded();
      await page.waitForTimeout(350);
      expect(await overflow(page), 'overflow in the footer').toEqual([]);

      // Every section was entered: the last one draws the card, and the rail (desktop) ends on 09.
      if (vp.width > 900) await expect(page.locator('#rail a.on')).toHaveText('09 Share');
      await expect(page.locator('html')).toHaveClass(/light/);
      await expect(page.locator('#logTtl')).toContainText('deleted within 24 hours');

      expect(seen.readouts, 'the page asks for the readout exactly once').toEqual(['GET /api/readout']);
      expect(seen.foreign, 'requests to other hosts').toEqual([]);
      expect(seen.errors, 'console errors').toEqual([]);
    });
  });
}

test.describe('desktop behaviour', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('shows the rows the fixture readout fills, and no "live" or "sample" tags', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible();
    const keys = await page.locator('#log .k').allTextContents();
    expect(keys.slice(0, 3)).toEqual(['network address', 'network owner', 'handshake']);
    await expect(page.locator('#log')).toContainText('203.0.113.');
    await expect(page.locator('#stepNet')).toContainText("It's about 40 km wide.");
    await expect(page.locator('#route')).toContainText('6 hops in between');
    await expect(page.locator('#says')).toContainText("You're on Example Corp's network.");
    await expect(page.locator('#says')).toContainText('Example DNS sees every site you visit.');
    await expect(page.locator('#kv')).toContainText('handshake signature');
    const tags = (await page.locator('.tag').allTextContents()).map((t) => t.toLowerCase());
    expect(tags.filter((t) => t.includes('sample') || t === 'live')).toEqual([]);
    await expect(page.locator('.legend')).toHaveCount(0);
  });

  for (const [name, fulfil] of [
    ['an empty readout', { status: 200, contentType: 'application/json', body: '{"v":1,"ms":1}' }],
    ['no edge at all', { status: 502, contentType: 'text/plain', body: 'bad gateway' }],
  ] as const) {
    test(`hides every row that needs the edge with ${name}`, async ({ page }) => {
      // A 502 is the one console error this case is allowed: it's the missing edge itself.
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.route('**/api/readout', (route) => route.fulfill(fulfil));
      await page.goto('/');
      await expect(page.locator('#log .row.id')).toBeVisible();
      const keys = await page.locator('#log .k').allTextContents();
      expect(keys).not.toContain('network address');
      expect(keys).not.toContain('network owner');
      expect(keys).not.toContain('handshake');
      expect(keys[0]).toBe('time zone');
      await expect(page.locator('#stepNet')).toBeHidden();
      await expect(page.locator('#stepTime')).toBeHidden();
      await expect(page.locator('#route')).toBeHidden();
      await expect(page.locator('#stepGeo')).toBeVisible();
      await expect(page.locator('#says')).not.toContainText('network.');
      await expect(page.locator('#says')).not.toContainText('sees every site you visit');
      await expect(page.locator('#kv')).not.toContainText('handshake signature');
      await expect(page.locator('#theirs')).not.toContainText('network owner');
      await expect(page.locator('#logTtl')).not.toContainText('hours');
      await page.locator('#s2').evaluate((el) => el.scrollIntoView());
      await page.mouse.wheel(0, 500);
      await page.waitForTimeout(400);
      await expect(page.locator('#ring')).not.toHaveClass(/on/);
      expect(errors).toEqual([]);
    });
  }

  test('keeps the hesitation label, the tab-away toast, the wipe button and the agent-vs-wiive panel', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible();

    await page.mouse.move(400, 300);
    await page.mouse.move(420, 320);
    await expect(page.locator('#hes')).toHaveClass(/on/, { timeout: 6000 });
    await expect(page.locator('#hes')).toContainText(/hesitated \d+\.\d s/);
    await page.mouse.move(500, 400);
    await expect(page.locator('#hes')).not.toHaveClass(/on/);

    // Leave the tab for 2 seconds, the way the page sees it.
    const hide = (hidden: boolean) => page.evaluate((h) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    await hide(true);
    await page.waitForTimeout(2000);
    await hide(false);
    await expect(page.locator('#toast')).toHaveClass(/on/);
    await expect(page.locator('#toast')).toContainText(/You left for \d+ seconds/);

    await expect(page.locator('#theirs li')).not.toHaveCount(0);
    await expect(page.locator('#theirs')).toContainText('device ID');
    await expect(page.locator('#s7 .handover')).toContainText('What your wiive hands over');
    await expect(page.locator('#s7 .handover')).toContainText('3 vegetarian mains');

    await page.locator('#s6').evaluate((el) => el.scrollIntoView());
    await page.locator('#secret').fill('user-A');
    await page.locator('#secret').press('x');
    await expect(page.locator('#tKeys')).toHaveText('1');
    await page.locator('#wipe').scrollIntoViewIfNeeded();
    await page.locator('#wipe').click();
    await expect(page.locator('#wipe')).toBeDisabled();
    await expect(page.locator('#wipe')).toHaveText('Gone. Closing the tab does the same thing.');
    await expect(page.locator('#secret')).toHaveValue('');
    await expect(page.locator('#tKeys')).toHaveText('0');
    await expect(page.locator('#moments')).not.toContainText('left the tab');
  });

  test('asks for precise location only after the button is pressed', async ({ page, context }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __geoCalls: number };
      w.__geoCalls = 0;
      const real = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
      navigator.geolocation.getCurrentPosition = (...args) => { w.__geoCalls++; return real(...args); };
    });
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 0, longitude: 0, accuracy: 12 });
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible();
    for (const id of SECTIONS) { await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView()); await page.waitForTimeout(100); }
    expect(await page.evaluate(() => (window as unknown as { __geoCalls: number }).__geoCalls)).toBe(0);
    await page.locator('#geoBtn').click();
    await expect(page.locator('#ringLabel')).toHaveText('± 12 m');
    expect(await page.evaluate(() => (window as unknown as { __geoCalls: number }).__geoCalls)).toBe(1);
  });
});

import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const SECRET = 'zebra-quartz-4471-plum';
const ONE_TIME = /^https:\/\/[0-9a-f]{40}\.d\.localhost\/x$/;

const edgeCsp = () => {
  const go = readFileSync(new URL('../../edge/server/server.go', import.meta.url), 'utf8');
  const lines = /const csp = ((?:"[^"]*"[ +\n\t]*)+)/.exec(go)?.[1].match(/"[^"]*"/g) ?? [];
  const policy = lines.map((l) => l.slice(1, -1)).join('');
  if (!policy.includes("default-src 'self'")) throw new Error('csp not found in edge/server/server.go');
  return `${policy}; connect-src 'self' https://*.d.localhost`;
};

async function open(page: Page) {
  await page.route(ONE_TIME, (route) => route.fulfill({ status: 204 }));
  await page.goto('/');
  await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
}

/** Moves the pointer and scrolls enough to give the recording more than a dozen events. */
async function wander(page: Page) {
  for (let i = 0; i < 6; i++) {
    await page.mouse.move(100 + i * 60, 200 + i * 30, { steps: 4 });
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(120);
  }
}

test.describe('replay, desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('replays the visit at 4x over a miniature, and the typed string is in no request, URL or storage', async ({ page }) => {
    const sent: string[] = [];
    page.on('request', (r) => sent.push(`${r.method()} ${r.url()} ${JSON.stringify(r.headers())} ${r.postData() ?? ''}`));
    const beacons: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') beacons.push(m.text()); });
    await open(page);
    await wander(page);
    await page.locator('#s6').evaluate((el) => el.scrollIntoView());
    await page.locator('#secret').click();
    await page.locator('#secret').pressSequentially(SECRET, { delay: 15 });
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('xy');
    await page.waitForTimeout(100);
    await expect(page.locator('#tDel')).toHaveText('2');
    await expect(page.locator('#masked')).not.toContainText(SECRET);
    await page.locator('#reveal').click();
    await expect(page.locator('#masked')).toContainText(SECRET.slice(0, -2));
    await page.locator('#reveal').click();

    await page.locator('#play').click();
    const frame = page.locator('#mini iframe');
    await expect(frame).toBeAttached();
    await expect(page.locator('#mini canvas').first()).toBeAttached();
    await expect(page.locator('#play')).toContainText('4×');
    await expect.poll(() => page.locator('#tl i').evaluate((e) => parseFloat((e as HTMLElement).style.width)), { timeout: 20000 }).toBe(100);
    const miniWidth = await page.locator('#mini').evaluate((e) => e.getBoundingClientRect().width);
    expect(miniWidth).toBeLessThan(260);
    const shown = await page.frameLocator('#mini iframe').locator('body').innerText();
    expect(shown.length).toBeGreaterThan(200);
    expect(shown).not.toContain(SECRET);
    await expect(page.locator('#moments li').first()).toBeVisible();

    const where = await page.evaluate(async (secret) => {
      const hits: string[] = [];
      const has = (label: string, v: unknown) => { if (JSON.stringify(v).includes(secret)) hits.push(label); };
      has('url', location.href);
      has('localStorage', { ...localStorage });
      has('sessionStorage', { ...sessionStorage });
      has('cookie', document.cookie);
      has('idb', await indexedDB.databases());
      has('caches', await caches.keys());
      return hits;
    }, SECRET);
    expect(where).toEqual([]);
    expect(await page.context().cookies()).toEqual([]);
    expect(sent.filter((s) => s.includes(SECRET) || s.includes(encodeURIComponent(SECRET))), 'requests carrying the string').toEqual([]);
    expect(beacons, 'console errors').toEqual([]);
  });

  test('the wipe button clears the recording, so there is nothing to replay', async ({ page }) => {
    await open(page);
    await wander(page);
    await page.locator('#s6').evaluate((el) => el.scrollIntoView());
    await page.locator('#play').click();
    await expect(page.locator('#mini iframe')).toBeAttached();
    await page.locator('#wipe').scrollIntoViewIfNeeded();
    await page.locator('#wipe').click();
    await expect(page.locator('#wipe')).toBeDisabled();
    await expect(page.locator('#mini iframe')).toHaveCount(0);
    await expect(page.locator('#moments')).not.toContainText(/hesitated|scrolled back/);
    await expect(page.locator('#tl u')).toHaveCount(0);
    await page.locator('#play').evaluate((b) => (b as HTMLButtonElement).click());
    await expect(page.locator('#toast')).toContainText('nothing to replay');
    await expect(page.locator('#mini iframe')).toHaveCount(0);
  });
});

test.describe('replay, under the edge CSP', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('plays with no policy violation', async ({ page }) => {
    const violations: string[] = [];
    await page.exposeFunction('__violation', (v: string) => { violations.push(v); });
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __violation: (v: string) => void }).__violation(`${e.violatedDirective} ${e.blockedURI}`)));
    const policy = edgeCsp();
    await page.route('**/*', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy } });
    }, { times: 1 });
    await open(page);
    await wander(page);
    await page.locator('#s6').evaluate((el) => el.scrollIntoView());
    await page.locator('#play').click();
    await expect(page.locator('#mini iframe')).toBeAttached();
    await expect.poll(() => page.locator('#tl i').evaluate((e) => parseFloat((e as HTMLElement).style.width)), { timeout: 20000 }).toBe(100);
    expect((await page.frameLocator('#mini iframe').locator('body').innerText()).length).toBeGreaterThan(200);
    expect(violations).toEqual([]);
  });
});

test.describe('replay, touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('labels a tap, a swipe back up and a pause with touch words', async ({ page }) => {
    await open(page);
    for (let i = 0; i < 4; i++) { await page.evaluate((y) => scrollTo(0, y), 900 * (i + 1)); await page.waitForTimeout(150); }
    await page.touchscreen.tap(200, 300);
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(3300);
    await page.touchscreen.tap(180, 400);
    await page.locator('#s6').evaluate((el) => el.scrollIntoView());
    await expect.poll(() => page.locator('#moments').innerText()).toMatch(/swiped back up/);
    const text = await page.locator('#moments').innerText();
    expect(text).toMatch(/paused \d\.\d s/);
    expect(text).toMatch(/tapped/);
    expect(text).not.toMatch(/hesitated|scrolled back|mouse|cursor|click/i);
  });
});

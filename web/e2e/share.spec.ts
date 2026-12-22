import { expect, test, type Page } from '@playwright/test';

const SECTIONS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'];
type Win = { __cardText: string[]; __shared: { text?: string; url?: string; title?: string; files?: { name: string; type: string; size: number }[] }[] };

/** Records every piece of text the page draws on the share card. */
const recordCardText = (page: Page) => page.addInitScript(() => {
  const w = window as unknown as { __cardText: string[] };
  w.__cardText = [];
  const real = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (text: string, ...rest: [number, number, number?]) {
    if (this.canvas.id === 'card') w.__cardText.push(text);
    return real.call(this, text, ...rest);
  };
});
const cardText = (page: Page) => page.evaluate(() => (window as unknown as Win).__cardText.join('\n'));

test.describe('the share card', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('is 1080 x 1080, and with every signal read it draws no location, employer, device ID, typed text or accessibility setting', async ({ page, context }) => {
    await recordCardText(page);
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 32.78, longitude: -96.8, accuracy: 12 });
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active', contrast: 'more' });
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
    expect(await page.locator('#card').evaluate((c: HTMLCanvasElement) => [c.width, c.height])).toEqual([1080, 1080]);

    // Before the visitor allows location, there are no street-level seconds.
    await expect.poll(() => cardText(page)).toContain('signals read about me');
    expect(await cardText(page)).not.toContain('street');

    for (const id of SECTIONS) { await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView()); await page.waitForTimeout(150); }
    await page.locator('#secret').fill('typed-secret-user-A');
    await page.locator('#geoBtn').click();
    await expect(page.locator('#ringLabel')).toHaveText('± 12 m');
    await expect.poll(() => cardText(page), { timeout: 4000 }).toContain('to find my street');
    await page.waitForTimeout(400);

    const drawn = (await cardText(page)).toLowerCase();
    const lines = [...new Set(drawn.split('\n'))];
    const count = await page.locator('#hudN').textContent();
    expect(lines.filter((l) => !/^\d+( s)?$/.test(l)).sort()).toEqual(['cookies used', 'miiror', 'see yours at miiror.com', 'signals read about me', 'single cookie.', 'to find my street', 'trackable', 'without a']);
    expect(lines).toContain(count);

    const whole = (await page.locator('#devid').textContent())!;
    expect(whole).toMatch(/^[0-9a-f]{4}·[0-9a-f]{4}·[0-9a-f]{4}$/i);
    const id = [whole, ...whole.split('·')];
    const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    const secrets = [
      ...id, tz, tz.split('/').pop()!.replace(/_/g, ' '),
      'Dallas', 'Texas', 'United States', '32.78', '96.8', '± 12', '203.0.113', 'Example Corp', 'host.example.net', 'Example DNS',
      'typed-secret-user-A', 'reduce', 'motion', 'contrast', 'forced', 'accessib',
    ];
    expect(secrets.filter((s) => drawn.includes(s.toLowerCase()))).toEqual([]);
  });

  test('opens the share sheet with the image and no link built from the visit', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as Win;
      w.__shared = [];
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d: ShareData) => !!d.files?.length });
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async (d: ShareData) => { w.__shared.push({ text: d.text, url: d.url, title: d.title, files: d.files?.map((f) => ({ name: f.name, type: f.type, size: f.size })) }); },
      });
    });
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
    await page.locator('#s9').evaluate((el) => el.scrollIntoView());
    await expect(page.locator('#holdHint')).toHaveCount(0);
    await page.locator('#shareBtn').click();
    await expect.poll(() => page.evaluate(() => (window as unknown as Win).__shared.length), { timeout: 20_000 }).toBe(1);
    const [shared] = await page.evaluate(() => (window as unknown as Win).__shared);
    expect(shared.text).toBe('Trackable without a single cookie. https://miiror.com/?from=share');
    expect(shared.url).toBeUndefined();
    expect(shared.files).toHaveLength(1);
    expect(shared.files![0]).toMatchObject({ name: 'miiror.png', type: 'image/png' });
    expect(shared.files![0].size).toBeGreaterThan(10_000);
    const url = new URL(page.url());
    expect(url.search + url.hash).toBe('');
  });

  test('shares the bare link where the sheet takes no files, and says so where there is no sheet', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as Win;
      w.__shared = [];
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
      Object.defineProperty(navigator, 'share', { configurable: true, value: async (d: ShareData) => { w.__shared.push({ text: d.text, url: d.url }); } });
    });
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
    await page.locator('#s9').evaluate((el) => el.scrollIntoView());
    await page.locator('#shareBtn').click();
    await expect.poll(() => page.evaluate(() => (window as unknown as Win).__shared.length), { timeout: 20_000 }).toBe(1);
    expect((await page.evaluate(() => (window as unknown as Win).__shared))[0].url).toBe('https://miiror.com/?from=share');

    await page.evaluate(() => Object.defineProperty(navigator, 'share', { configurable: true, value: undefined }));
    await page.locator('#shareBtn').click();
    await expect(page.locator('#toast')).toContainText("This browser can't open a share sheet.");
  });

  test('still downloads and shares the card in a browser without canvas.toBlob', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as Win;
      w.__shared = [];
      Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', { configurable: true, value: undefined });
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d: ShareData) => !!d.files?.length });
      Object.defineProperty(navigator, 'share', { configurable: true, value: async (d: ShareData) => { w.__shared.push({ files: d.files?.map((f) => ({ name: f.name, type: f.type, size: f.size })) }); } });
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
    await page.locator('#s9').evaluate((el) => el.scrollIntoView());
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#dlBtn').click()]);
    expect(download.suggestedFilename()).toBe('miiror.png');
    await page.locator('#shareBtn').click();
    await expect.poll(() => page.evaluate(() => (window as unknown as Win).__shared.length), { timeout: 20_000 }).toBe(1);
    const [shared] = await page.evaluate(() => (window as unknown as Win).__shared);
    expect(shared.files![0]).toMatchObject({ name: 'miiror.png', type: 'image/png' });
    expect(shared.files![0].size).toBeGreaterThan(10_000);
    expect(errors).toEqual([]);
  });

  test('says so when the share sheet fails, and stays quiet when the visitor closes it', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __fail: string };
      w.__fail = 'AbortError';
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
      Object.defineProperty(navigator, 'share', { configurable: true, value: () => Promise.reject(new DOMException('x', w.__fail)) });
    });
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
    await page.locator('#s9').evaluate((el) => el.scrollIntoView());
    await page.locator('#shareBtn').click();
    await page.waitForTimeout(1500);
    await expect(page.locator('#toast')).not.toContainText('share sheet');
    await page.evaluate(() => { (window as unknown as { __fail: string }).__fail = 'NotAllowedError'; });
    await page.locator('#shareBtn').click();
    await expect(page.locator('#toast')).toContainText("This browser can't open a share sheet. Download the image instead.");
  });

  test('the line beside the card counts 2 numbers, then 3 once location is allowed', async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 32.78, longitude: -96.8, accuracy: 12 });
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
    await page.locator('#s9').evaluate((el) => el.scrollIntoView());
    await expect(page.locator('#s9 .lede')).toContainText('It carries 2 numbers');
    await page.locator('#s2').evaluate((el) => el.scrollIntoView());
    await page.locator('#geoBtn').click();
    await expect(page.locator('#ringLabel')).toHaveText('± 12 m');
    await page.locator('#s9').evaluate((el) => el.scrollIntoView());
    await expect(page.locator('#s9 .lede')).toContainText('It carries 3 numbers');
  });

  test('downloads the card as a PNG', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
    await page.locator('#s9').evaluate((el) => el.scrollIntoView());
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#dlBtn').click()]);
    expect(download.suggestedFilename()).toBe('miiror.png');
  });
});

const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const WEBVIEWS = {
  Instagram: `${IOS} Instagram 361.0.0.35.82 (iPhone16,1; iOS 18_1; en_US; en; scale=3.00; 1179x2556; 674117118)`,
  TikTok: `${IOS} musical_ly_37.5.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/en Region/US BytedanceWebview/d8a21c6`,
  Facebook: `${IOS} [FBAN/FBIOS;FBAV/488.0.0.69.103;FBBV/660000000;FBDV/iPhone16,1;FBMD/iPhone;FBSN/iOS;FBSV/18.1;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]`,
  X: `${IOS} Twitter for iPhone/10.68`,
};

for (const [app, userAgent] of Object.entries(WEBVIEWS)) {
  test.describe(`in the ${app} in-app browser`, () => {
    test.use({ userAgent, viewport: { width: 390, height: 844 } });

    test('shows the card as an image with "press and hold to save"', async ({ page, baseURL }) => {
      const errors: string[] = [], foreign: string[] = [];
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(String(e)));
      // The one-time name is the only other host the page may ask for. Nothing listens there in dev.
      const oneTime = /^https:\/\/[0-9a-f]{40}\.d\.localhost\/x$/;
      await page.route(oneTime, (route) => route.fulfill({ status: 204 }));
      page.on('request', (r) => { if (!/^(data|blob):/.test(r.url()) && !oneTime.test(r.url()) && new URL(r.url()).origin !== new URL(baseURL!).origin) foreign.push(r.url()); });
      await page.goto('/');
      await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
      await page.locator('#s9').evaluate((el) => el.scrollIntoView());
      await expect(page.locator('#holdHint')).toBeVisible();
      await expect(page.locator('#holdHint')).toHaveText(/press and hold to save/i);
      await expect(page.locator('#shareBtn')).toBeHidden();
      await expect(page.locator('#dlBtn')).toBeHidden();
      await expect(page.locator('#card')).toBeHidden();
      const img = page.locator('#cardImg');
      await expect(img).toBeVisible();
      await expect.poll(() => img.evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight])).toEqual([1080, 1080]);
      expect(await img.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
      const box = (await img.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(Math.abs(box.width - box.height)).toBeLessThan(1); // square, not stretched to the height attribute
      expect(foreign).toEqual([]);
      expect(errors).toEqual([]);
    });
  });
}

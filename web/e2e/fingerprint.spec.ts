import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 1440, height: 900 } });

const ready = async (page: Page) => { await page.goto('/'); await expect(page.locator('#log .row.id')).toBeVisible(); };
const keys = (page: Page) => page.locator('#kv td:first-child').allTextContents();

test('shows each component of the device ID, and the rarity as an estimate', async ({ page }) => {
  await ready(page);
  expect(await keys(page)).toEqual(expect.arrayContaining(['handshake signature', 'system, from your packets', 'graphics chip', 'fonts found', 'drawing signature', 'audio signature', 'processor and memory']));
  await expect(page.locator('#kv')).toContainText(/\d+ of 44/);
  await expect(page.locator('#devid')).toHaveText(/^[0-9A-F]{4}·[0-9A-F]{4}·[0-9A-F]{4}$/);
  // The same ID everywhere it's printed: the log in section 01 and the 3 rows under the table.
  const id = await page.locator('#devid').textContent();
  await expect(page.locator('#log .row.id')).toContainText(id!);
  expect(new Set(await page.locator('#same b').allTextContents())).toEqual(new Set([id]));
  await expect(page.locator('#s4 .rare')).toContainText(/About 1 in [\d,]+ browsers look like yours/);
  await expect(page.locator('#s4 .rare .tag')).toHaveText('AN ESTIMATE');
  await expect(page.locator('#s4')).toContainText("AmIUnique's 2016 public study");
  await expect(page.locator('#s4 .fp-noise')).toHaveCount(0);
});

test('rebuilds the same ID on a second load', async ({ page }) => {
  await ready(page);
  const first = await page.locator('#devid').textContent();
  await page.reload();
  await expect(page.locator('#log .row.id')).toBeVisible();
  await expect(page.locator('#devid')).toHaveText(first!);
});

test('says so when the browser adds noise to drawing, and keeps it out of the ID', async ({ page }) => {
  // What a noise-adding browser does: every read of the same drawing comes back a little different.
  await page.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (...args) { return real.apply(this, args) + Math.random(); };
  });
  await ready(page);
  await expect(page.locator('#kv')).toContainText('noise added by your browser, left out');
  await expect(page.locator('#s4 .fp-noise')).toContainText('Your browser adds noise to its drawing signature. We read it 2 times and got 2 answers.');
  const first = await page.locator('#devid').textContent();
  await page.reload();
  await expect(page.locator('#log .row.id')).toBeVisible();
  await expect(page.locator('#devid')).toHaveText(first!);
});

test('says so when the audio signature moves between 2 reads', async ({ page }) => {
  await page.addInitScript(() => {
    const real = AudioBuffer.prototype.getChannelData;
    AudioBuffer.prototype.getChannelData = function (c) { const d = real.call(this, c); for (let i = 0; i < d.length; i += 50) d[i] += Math.random() * 1e-4; return d; };
  });
  await ready(page);
  await expect(page.locator('#s4 .fp-noise')).toContainText('Your browser adds noise to its audio signature.');
  await expect(page.locator('#kv tr', { hasText: 'audio signature' })).toContainText('left out');
});

test('says so when audio noise is the same on every read, which 2 reads alone would miss', async ({ page }) => {
  // What a farbling browser does: every sample is scaled by one factor for the whole visit.
  await page.addInitScript(() => {
    const real = AudioBuffer.prototype.getChannelData;
    AudioBuffer.prototype.getChannelData = function (c) { const d = real.call(this, c); for (let i = 0; i < d.length; i++) d[i] *= .9993; return d; };
  });
  await ready(page);
  await expect(page.locator('#s4 .fp-noise')).toContainText('Your browser adds noise to its audio signature. We rendered a flat signal and it came back changed.');
  await expect(page.locator('#kv tr', { hasText: 'audio signature' })).toContainText('left out');
});

test('still builds the page when a late read hangs or throws', async ({ page }) => {
  await page.addInitScript(() => {
    OfflineAudioContext.prototype.startRendering = () => new Promise(() => {});
    Object.defineProperty(navigator.storage, 'estimate', { value: () => new Promise(() => {}) });
    Object.defineProperty(window, 'speechSynthesis', { get() { throw new Error('blocked'); } });
  });
  // The page gives each read 1.5 s, then builds without it.
  await page.goto('/');
  await expect(page.locator('#devid')).toHaveText(/^[0-9A-F]{4}·[0-9A-F]{4}·[0-9A-F]{4}$/);
  await expect(page.locator('#kv tr', { hasText: 'audio signature' })).toContainText('blocked');
  await expect(page.locator('#s4 .fp-noise')).toHaveCount(0);
  await expect(page.locator('#says .say')).not.toHaveCount(0);
});

test('follows the reveal rules: 6 lines, the fallback for incognito, the age as a guess', async ({ page }) => {
  await ready(page);
  await expect(page.locator('#says .say')).toHaveCount(6);
  await expect(page.locator('#says')).toContainText("Incognito wouldn't have hidden any of this.");
  await expect(page.locator('#says .say', { hasText: /years? old/ }).locator('.tag')).toHaveText('A GUESS');
  await expect(page.locator('#says')).not.toContainText('installed.');
});

test('fills the row from the backup pool when the edge gives no employer or DNS', async ({ page }) => {
  await page.route('**/api/readout', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"v":1,"ms":1,"network":{"owner":"Example Fibre","kind":"isp"}}' }));
  await ready(page);
  await expect(page.locator('#says')).not.toContainText('Example Fibre');
  await expect(page.locator('#says')).toContainText('You read en.');
  await expect(page.locator('#says')).toContainText('Your screen is 1440 × 900');
  expect(await page.locator('#says .say').count()).toBeLessThanOrEqual(6);
});

test('keeps accessibility settings on the page: in section 04, and in no request, URL or share card', async ({ page }) => {
  const sent: string[] = [];
  page.on('request', (r) => sent.push(`${r.method()} ${r.url()} ${r.postData() ?? ''} ${JSON.stringify(r.headers())}`));
  await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
  await ready(page);
  const without = await page.locator('#devid').textContent();
  await expect(page.locator('#kv tr', { hasText: 'accessibility settings' })).toContainText('reduced motion, forced colours. Not in your ID. Shown here and sent nowhere.');
  for (const id of ['s5', 's6', 's7', 's8', 's9']) { await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView()); await page.waitForTimeout(150); }
  const outside = await page.evaluate(() => [...document.querySelectorAll('main section:not(#s4), footer, header')].map((n) => n.textContent).join(' '));
  expect(outside).not.toMatch(/reduced motion|forced colours/i);
  expect(page.url()).not.toMatch(/motion|colou?rs|access/i);
  expect(sent.filter((s) => /reduced|forced|prefers|accessib|a11y/i.test(s.replace(/\/src\/[^ ]*|\/@[^ ]*|\/node_modules\/[^ ]*/g, '')))).toEqual([]);
  // And they're not in the hash: the ID is the same with the settings off.
  await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' });
  await page.reload();
  // The page comes back scrolled to where it was, so wait on section 04 itself.
  await expect(page.locator('#devid')).toHaveText(/·/);
  await expect(page.locator('#kv')).not.toContainText('accessibility settings');
  await expect(page.locator('#devid')).toHaveText(without!);
});

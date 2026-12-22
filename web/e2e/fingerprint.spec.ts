import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 1440, height: 900 } });

// The log in section 01 prints a row every 260 ms, and the ID is the last one: about 4 s on a quiet machine.
const idRow = (page: Page) => expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
const ready = async (page: Page) => { await page.goto('/'); await idRow(page); };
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
  await idRow(page);
  await expect(page.locator('#devid')).toHaveText(first!);
});

test('rebuilds the same ID in a normal window, a private window and after clearing cookies', async ({ browser, baseURL }) => {
  // What the 3 rows under the table claim, in the one browser it can be checked in. A persistent profile
  // is a normal window. A fresh context shares nothing with it, which is what a private window is.
  const dir = mkdtempSync(join(tmpdir(), 'miiror-profile-'));
  const normal = await chromium.launchPersistentContext(dir, { viewport: { width: 1440, height: 900 } });
  const priv = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const read = async (page: Page) => { await page.goto(baseURL!); await expect(page.locator('#devid')).toHaveText(/·/); return page.locator('#devid').textContent(); };
    const a = normal.pages()[0] ?? await normal.newPage();
    const id = await read(a);
    expect(await a.locator('#same span').allTextContents()).toEqual(['Normal window', 'Private window', 'After clearing cookies']);
    expect(await read(await priv.newPage())).toBe(id);
    await normal.clearCookies();
    await a.evaluate(() => { try { localStorage.clear(); sessionStorage.clear(); } catch { /* nothing to clear */ } });
    expect(await read(a)).toBe(id);
  } finally {
    await normal.close(); await priv.close();
    rmSync(dir, { recursive: true, force: true });
  }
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
  await idRow(page);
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
  // A browser with a small disk reports a storage allowance low enough to read as a private window, and the page then says so, as a guess.
  await expect(page.locator('#says')).toContainText(/Incognito wouldn't have hidden any of this\.|You're in a private window\. It didn't hide any of this\./);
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

test('counts the same number of signals with accessibility settings on, so the share card gives nothing away', async ({ page }) => {
  const total = async () => {
    await page.goto('/');
    await idRow(page);
    for (const id of ['s2', 's3', 's4', 's5', 's6', 's7', 's8', 's9']) { await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView()); await page.waitForTimeout(250); }
    await page.waitForTimeout(700);
    return page.locator('#hudN').textContent();
  };
  const off = await total();
  await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active', contrast: 'more' });
  const on = await total();
  await page.locator('#s4').evaluate((el) => el.scrollIntoView());
  await expect(page.locator('#kv')).toContainText('accessibility settings');
  expect(Number(off)).toBeGreaterThan(10);
  expect(on).toBe(off);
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

for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`raises 0 permission prompts while the whole page is scrolled, at ${vp.width} x ${vp.height}`, async ({ page }) => {
    // Guardrail 4. Every call that can raise a browser prompt is counted here. With no button pressed, the count stays 0.
    await page.setViewportSize(vp);
    await page.addInitScript(() => {
      const asked: string[] = [];
      (window as unknown as { __asked: string[] }).__asked = asked;
      const wrap = (obj: unknown, name: string, label: string) => {
        const o = obj as Record<string, unknown> | undefined;
        if (!o || typeof o[name] !== 'function') return;
        const real = o[name] as (...a: unknown[]) => unknown;
        try { Object.defineProperty(o, name, { configurable: true, value(this: unknown, ...a: unknown[]) { asked.push(label); return real.apply(this, a); } }); } catch { /* not ours to wrap */ }
      };
      const n = navigator as unknown as Record<string, unknown>, w = window as unknown as Record<string, unknown>;
      wrap(n.geolocation, 'getCurrentPosition', 'location'); wrap(n.geolocation, 'watchPosition', 'location');
      wrap(n.mediaDevices, 'getUserMedia', 'camera or microphone'); wrap(n.mediaDevices, 'getDisplayMedia', 'screen');
      for (const m of ['read', 'readText', 'write', 'writeText']) wrap(n.clipboard, m, 'clipboard');
      wrap(w.DeviceMotionEvent, 'requestPermission', 'motion'); wrap(w.DeviceOrientationEvent, 'requestPermission', 'motion');
      wrap(w.Notification, 'requestPermission', 'notifications');
      wrap(n.storage, 'persist', 'persistent storage'); wrap(n.permissions, 'request', 'permissions');
      wrap(w, 'queryLocalFonts', 'local fonts'); wrap(n, 'requestMIDIAccess', 'midi'); wrap(n, 'requestMediaKeySystemAccess', 'media keys');
      for (const dev of ['bluetooth', 'usb', 'hid', 'serial']) wrap(n[dev], 'requestDevice', dev), wrap(n[dev], 'requestPort', dev);
      wrap(w, 'showOpenFilePicker', 'files'); wrap(w, 'showDirectoryPicker', 'files');
      wrap(Object.getPrototypeOf(w.speechSynthesis ?? {}), 'speak', 'speech');
    });
    await ready(page);
    for (const id of ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9']) {
      await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await page.mouse.wheel(0, vp.height * .6);
      await page.waitForTimeout(300);
    }
    await page.locator('footer').scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => (window as unknown as { __asked: string[] }).__asked)).toEqual([]);
    // The counter works: the one button that asks for something is seen asking.
    await page.locator('#geoBtn').click();
    expect(await page.evaluate(() => (window as unknown as { __asked: string[] }).__asked)).toEqual(['location']);
  });
}

test.describe('the opt-in rarity count', () => {
  const SALT = '00112233445566778899aabbccddeeff';
  const withSalt = async (page: Page, answer: { status: number; body: string }) => {
    const posts: { body: string; headers: Record<string, string> }[] = [];
    const fixture = JSON.parse(readFileSync(new URL('../fixtures/readout.json', import.meta.url), 'utf8'));
    await page.route('**/api/readout', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...fixture, rarity: { salt: SALT, rotatesDays: 30 } }) }));
    await page.route('**/api/rarity', (route) => {
      posts.push({ body: route.request().postData() ?? '', headers: route.request().headers() });
      return route.fulfill({ status: answer.status, contentType: 'application/json', body: answer.body });
    });
    return posts;
  };

  for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test(`sends SHA-256(salt:ID) and nothing else, only after the button is pressed, at ${vp.width} x ${vp.height}`, async ({ page }) => {
      await page.setViewportSize(vp);
      await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
      const posts = await withSalt(page, { status: 200, body: '{"same":1,"total":1204}' });
      const others: string[] = [];
      page.on('request', (r) => { if (r.method() !== 'GET' && !new URL(r.url()).pathname.startsWith('/api/count/')) others.push(`${r.method()} ${new URL(r.url()).pathname}`); });
      await ready(page);
      for (const id of ['s2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's4']) { await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView()); await page.waitForTimeout(150); }
      expect(posts, 'nothing is sent before the press').toEqual([]);
      expect(others).toEqual([]);

      await expect(page.locator('#s4 .optin')).toContainText('The server keeps a salted count for up to 30 days, then deletes it.');
      await expect(page.locator('#s4 .optin')).toContainText('Nothing is sent unless you press.');
      await expect(page.locator('#s4 .rare .tag').first()).toHaveText('AN ESTIMATE');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no sideways scroll').toBe(true);

      const id = (await page.locator('#devid').textContent())!;
      await page.locator('#rarityBtn').click();
      await expect(page.locator('#s4 .optin-out')).toContainText("Nobody else has sent this ID. It's 1 of 1,204 counted.");
      await expect(page.locator('#s4 .optin-out .tag')).toHaveText('A COUNT');
      await expect(page.locator('#rarityBtn')).toHaveCount(0);

      expect(posts).toHaveLength(1);
      expect(others).toEqual(['POST /api/rarity']);
      const hash = createHash('sha256').update(`${SALT}:${id.replace(/·/g, '')}`).digest('hex');
      expect(JSON.parse(posts[0].body)).toEqual({ salt: SALT, hash });
      // No cookie, and nothing about the visitor in the body: not the ID, not the accessibility settings that are on.
      expect(posts[0].headers.cookie).toBeUndefined();
      expect(posts[0].body).not.toMatch(new RegExp(`${id.replace(/·/g, '|')}|reduced|forced|motion|Example`, 'i'));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), 'no sideways scroll after the answer').toBe(true);
    });
  }

  test('says nothing was counted when the salt has rotated, and claims no number', async ({ page }) => {
    await withSalt(page, { status: 409, body: 'salt rotated' });
    await ready(page);
    await page.locator('#rarityBtn').click();
    await expect(page.locator('#s4 .optin-out')).toContainText('nothing was counted');
    await expect(page.locator('#s4 .optin-out .rare')).toHaveCount(0);
  });

  test('shows no button when the edge sends no salt', async ({ page }) => {
    const { rarity: _salt, ...noSalt } = JSON.parse(readFileSync(new URL('../fixtures/readout.json', import.meta.url), 'utf8'));
    await page.route('**/api/readout', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(noSalt) }));
    await ready(page);
    await expect(page.locator('#rarityBtn')).toHaveCount(0);
    await expect(page.locator('#s4 .rare .tag')).toHaveText('AN ESTIMATE');
  });
});

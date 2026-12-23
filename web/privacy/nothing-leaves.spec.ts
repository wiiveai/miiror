import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page, type Request } from '@playwright/test';
import { load, tour, watchErrors } from '../e2e/lib';
import { makeZip } from '../tests/helpers/zip';
import { findLeaks, foreignHosts, windows, withBody, type Needle, type Seen } from './leaks';

// WII-6806. Guardrail 1, proved on the built page against the real edge binary:
// a full visit, then every request the browser made is searched for everything the visitor made.
// The browser thinks miiror.com is this machine (playwright.privacy.config.ts), so each URL is the one a visitor's browser would ask for.

const TYPED = 'canary-7f3a typed by user-A';
const FAKE = { latitude: 47.61234, longitude: -122.33211, accuracy: 12 };
const NAME = 'your_activity_off_meta_technologies.json';
const file = readFileSync(fileURLToPath(new URL(`../fixtures/meta/${NAME}`, import.meta.url)));
const zip = makeZip([
  { name: 'start_here.html', data: '<html></html>' },
  { name: `apps_and_websites_off_of_facebook/${NAME}`, data: file },
]);
const logFile = fileURLToPath(new URL('../.edge-run/requests.log', import.meta.url));
const countsFile = fileURLToPath(new URL('../.edge-run/counts.json', import.meta.url));

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce', forcedColors: 'active' } });

const record = (page: Page): { seen: Seen[]; done: () => Promise<void> } => {
  const pending: Promise<void>[] = [], seen: Seen[] = [];
  page.context().on('request', (r: Request) => {
    pending.push((async () => { seen.push({ method: r.method(), url: r.url(), headers: await r.allHeaders(), body: r.postDataBuffer() }); })().catch(() => undefined));
  });
  return { seen, done: async () => { await Promise.all(pending); } };
};

const businesses = [...file.toString('utf8').matchAll(/"name":\s*"([^"]{6,})"/g)].map((m) => m[1]);

/** Everything the page made on a visit that no request may carry. */
const needles = (deviceId: string): Needle[] => [
  { name: 'the typed string', text: TYPED },
  { name: 'the typed string (start)', text: 'canary-7f3a' },
  { name: 'the fake latitude', text: String(FAKE.latitude) },
  { name: 'the fake longitude', text: String(FAKE.longitude) },
  { name: 'the fake latitude, rounded', text: '47.612' },
  { name: 'the fake longitude, rounded', text: '122.332' },
  { name: 'the device ID', text: deviceId },
  { name: 'the device ID, no dots', text: deviceId.replaceAll('·', '') },
  ...deviceId.split('·').map((g) => ({ name: `device ID part ${g}`, text: g })),
  ...['rrweb', '"source":', '"timestamp":', 'hesitated', 'scrolled back up', 'left the tab'].map((t) => ({ name: `a replay event (${t})`, text: t })),
  ...['prefers-reduced-motion', 'prefers-contrast', 'prefers-color-scheme', 'forced-colors', 'reduced-motion', 'reducedMotion'].map((t) => ({ name: `an accessibility setting (${t})`, text: t })),
  ...businesses.map((b) => ({ name: `a business from the dropped file (${b})`, text: b })),
  ...windows(file).map((bytes, i) => ({ name: `file byte window ${i}`, bytes })),
  ...windows(zip).map((bytes, i) => ({ name: `zip byte window ${i}`, bytes })),
];

async function drop(page: Page, name: string, bytes: Buffer) {
  const dt = await page.evaluateHandle(([n, b64]) => {
    const d = new DataTransfer();
    d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], n));
    return d;
  }, [name, bytes.toString('base64')] as const);
  await page.locator('#drop').dispatchEvent('dragenter', { dataTransfer: dt });
  await page.locator('#drop').dispatchEvent('drop', { dataTransfer: dt });
}

const RTC_USED = 'miiror: RTCPeerConnection used';
/** WebRTC reaches any host: the policy doesn't stop it and Playwright sees no request. The page uses none, so any use is an error. */
const forbidWebRTC = (page: Page) => page.addInitScript((message) => {
  const used = function () { console.error(message); throw new Error(message); };
  Object.assign(window, { RTCPeerConnection: used, webkitRTCPeerConnection: used });
}, RTC_USED);

/** The whole visit: 9 sections, typing, the replay, a fake position, a dropped Meta file and the share card. */
async function visit(page: Page): Promise<string> {
  await forbidWebRTC(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
    Object.defineProperty(navigator, 'share', { configurable: true, value: () => Promise.resolve() });
  });
  await page.context().grantPermissions(['geolocation']);
  await page.context().setGeolocation(FAKE);
  await load(page, 15_000);
  await tour(page);

  await page.locator('#s2').evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.locator('#geoBtn').click();
  await expect(page.locator('#ringLabel')).toHaveText('± 12 m');

  await page.locator('#s6').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.mouse.move(300, 300); await page.mouse.move(700, 500, { steps: 25 });
  await page.locator('#secret').pressSequentially(TYPED, { delay: 5 });
  await page.locator('#reveal').click();
  await expect(page.locator('#masked')).toHaveText(TYPED);
  await page.locator('#play').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('ControlOrMeta+C');
  await page.waitForTimeout(1500);

  await expect(async () => {
    await page.locator('#s8').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expect(page.locator('.metabox')).toHaveAttribute('data-ready', '1', { timeout: 1500 });
  }).toPass({ timeout: 15_000 });
  await drop(page, 'facebook-export.zip', zip);
  await expect(page.locator('.metasum')).toContainText('8 businesses sent Meta');
  await page.locator('#metafile').setInputFiles({ name: NAME, mimeType: 'application/json', buffer: file });
  await expect(page.locator('.metasum')).toContainText('8 businesses sent Meta');

  await page.locator('#s9').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(600);
  const download = page.waitForEvent('download');
  await page.locator('#dlBtn').click();
  expect((await download).suggestedFilename()).toBe('miiror.png');
  await page.locator('#shareBtn').click();
  await page.locator('footer').scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  await page.waitForLoadState('networkidle');

  const id = (await page.locator('#devid').textContent())!;
  expect(id).toMatch(/^[0-9A-F]{4}·[0-9A-F]{4}·[0-9A-F]{4}$/);
  return id;
}

test('nothing the visitor makes leaves the browser, and every request goes to miiror.com', async ({ page }) => {
  const errors = watchErrors(page);
  const { seen, done } = record(page);
  const deviceId = await visit(page);
  await done();

  expect(new URL(page.url()).origin).toBe('https://miiror.com');
  expect(seen.length, 'the visit made requests').toBeGreaterThan(10);
  const paths = seen.map((r) => new URL(r.url).pathname);
  expect(paths, 'the readout was fetched from the real edge').toContain('/api/readout');
  expect(seen.some((r) => new URL(r.url).hostname.endsWith('.miiror.com')), 'a subdomain was asked for').toBe(true);
  expect(paths, 'the opt-in count was never pressed').not.toContain('/api/rarity');
  expect(paths.filter((p) => p === '/api/readout')).toHaveLength(1);

  expect(foreignHosts(seen), 'requests to a host that is not miiror.com or under it').toEqual([]);
  expect(findLeaks(seen, needles(deviceId)), 'things the visitor made, found in a request').toEqual([]);
  expect(withBody(seen), 'requests with a body').toEqual([]);

  const edgeSide = [logFile, countsFile].map((f) => { try { return readFileSync(f); } catch { return Buffer.alloc(0); } });
  const edgeSeen: Seen[] = edgeSide.map((body, i) => ({ method: 'FILE', url: i ? 'counts.json' : 'requests.log', headers: {}, body }));
  expect(findLeaks(edgeSeen, needles(deviceId).filter((n) => !n.name.includes('window'))), 'things the visitor made, found in what the edge kept').toEqual([]);

  // The timing servers are Cloud Run in production and send CORS headers. The edge here has no /t, so the browser says so.
  expect(errors.filter((e) => !/https:\/\/t-[a-z0-9-]+\.miiror\.com\/t/.test(e))).toEqual([]);
});

test('the check catches a leak: the typed string sent to our own edge is found', async ({ page }) => {
  const { seen, done } = record(page);
  await load(page, 15_000);
  const typed = 'canary-7f3a typed by user-A';
  await page.evaluate((t) => fetch('/api/count/visit', { method: 'POST', body: t }), typed);
  await page.evaluate((t) => fetch(`/api/count/section07?q=${encodeURIComponent(t)}`, { method: 'POST' }), typed);
  await done();
  const hits = findLeaks(seen, [{ name: 'typed', text: typed }]);
  expect(hits).toHaveLength(2);
  expect(foreignHosts([{ method: 'GET', url: 'https://example.net/x', headers: {}, body: null }])).toEqual(['https://example.net/x']);
});

test('the check catches a leak: a Blob or streamed body is flagged, though Playwright cannot read it', async ({ page }) => {
  const { seen, done } = record(page);
  await load(page, 15_000);
  await page.evaluate((t) => {
    navigator.sendBeacon('/api/count/visit?by=beacon', new Blob([t]));
    const form = new FormData();
    form.append('f', new File([t], 'x'));
    navigator.sendBeacon('/api/count/visit?by=form', form);
    void fetch('/api/count/visit?by=blob', { method: 'POST', body: new Blob([t]) }).catch(() => undefined);
    void fetch('/api/count/visit?by=stream', { method: 'POST', body: new Blob([t]).stream(), duplex: 'half' } as RequestInit).catch(() => undefined);
  }, TYPED);
  const planted = () => withBody(seen).map((line) => /\?by=(\w+)/.exec(line)?.[1]).sort();
  await expect.poll(planted).toEqual(['beacon', 'blob', 'form', 'stream']);
  await done();
});

test('the check catches a leak: any use of WebRTC is an error', async ({ page }) => {
  const errors = watchErrors(page);
  await forbidWebRTC(page);
  await load(page, 15_000);
  const threw = await page.evaluate(() => ['RTCPeerConnection', 'webkitRTCPeerConnection'].map((name) => {
    const Peer = (window as unknown as Record<string, typeof RTCPeerConnection>)[name];
    try { new Peer({ iceServers: [{ urls: 'stun:example.net:3478' }] }); return false; } catch { return true; }
  }));
  expect(threw).toEqual([true, true]);
  await expect.poll(() => errors.filter((e) => e === RTC_USED)).toHaveLength(2);
});

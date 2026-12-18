import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Request } from '@playwright/test';
import { REGIONS } from '../../src/timing/regions';
import { load, tour, watchErrors } from '../lib';

// WII-6824, guardrails 1, 3, 4, 7 and 8, on the built page (what ships).
// One full visit: every section, typing in section 06, the replay, the share card. Then:
//   1. no request carried anything the visitor generated, and nothing was stored
//   4. nothing that needs a prompt was asked for without a button press
//   7. the share card drew only its fixed words and bare counts
//   8. the employer network and the accessibility settings are in no request, no URL and not on the card

// The visit runs with accessibility settings switched on, so a leak of one would have something to leak.
test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce', forcedColors: 'active' } });

const CANARY = 'canary-7f3a typed by user-A';
/** Every string the card may draw. Anything else on the card fails the run. */
const CARD_TEXT = [/^miiror$/, /^Trackable$/, /^without a$/, /^single cookie\.$/, /^\d{1,5}$/, /^signals read about me$/, /^cookies used$/, /^\d{1,5} s$/, /^to find my street$/, /^See yours at miiror\.com$/];

/**
 * Every path the built page may ask for: itself, the edge's calls, the files the build wrote and the fonts its stylesheet names.
 * The list is exact. A path is a place to carry data, so a new endpoint is added here by the PR that adds it.
 */
function allowedPaths(): string[] {
  const assets = fileURLToPath(new URL('../../dist/assets', import.meta.url));
  const files = readdirSync(assets);
  const fonts = files.filter((f) => f.endsWith('.css')).flatMap((f) => [...readFileSync(`${assets}/${f}`, 'utf8').matchAll(/url\((\/fonts\/[\w.-]+)\)/g)].map((m) => m[1]));
  const token = (JSON.parse(readFileSync(fileURLToPath(new URL('../../fixtures/readout.json', import.meta.url)), 'utf8')) as { dns: { token: string } }).dns.token;
  return [
    '/', '/api/readout', '/api/trace', `/api/dns/${token}`, ...EVENTS.map((e) => `/api/count/${e}`),
    '/data/trackers/_meta.json', '/data/trackers/_sites.json', '/data/trackers/_top.json', '/data/map/streets.pmtiles', ...REGIONS.map((r) => `/t/${r.id}`),
    ...files.map((f) => `/assets/${f}`), ...fonts,
  ];
}
/** The anonymous counts the page may post: a fixed path each, no body (tests/hosts.test.ts pins the list in the source). */
const EVENTS = ['visit', 'shared', 'section07', 'share', 'wiive'];
const isBeacon = (r: Request) => r.method() === 'POST' && EVENTS.some((e) => new URL(r.url()).pathname === `/api/count/${e}`) && r.postData() === null;
/** The one-time name that makes the visitor's resolver ask our DNS server. It's the only host besides the page's own, and it's sent no body. */
const ONE_TIME = /^https:\/\/[0-9a-f]{40}\.d\.localhost\/x$/;
/** Request headers a browser sets by itself. Anything else was put there by the page. */
const BROWSER_HEADER = /^(:\w+|host|connection|content-length|accept|accept-encoding|accept-language|cache-control|pragma|user-agent|referer|origin|priority|upgrade-insecure-requests|if-modified-since|if-none-match|range|sec-[a-z-]+)$/;

type Probe = { card: string[]; cardImages: number; asked: string[]; shared: unknown[] };

test('a full visit sends nothing the visitor made, stores nothing, asks for nothing, and the card carries only counts', async ({ page, context, baseURL }) => {
  const errors = watchErrors(page);
  const requests: Request[] = [], sockets: string[] = [];
  context.on('request', (r) => requests.push(r));
  page.on('websocket', (ws) => sockets.push(ws.url()));

  await page.addInitScript(() => {
    const w = window as unknown as { __probe: Probe };
    const probe: Probe = w.__probe = { card: [], cardImages: 0, asked: [], shared: [] };
    const proto = CanvasRenderingContext2D.prototype;
    for (const fn of ['fillText', 'strokeText'] as const) {
      const real = proto[fn];
      proto[fn] = function (this: CanvasRenderingContext2D, text: string, ...rest: [number, number, number?]) {
        if (this.canvas.id === 'card') probe.card.push(String(text));
        return real.call(this, text, ...rest);
      };
    }
    const realImage = proto.drawImage as (...a: unknown[]) => void;
    proto.drawImage = function (this: CanvasRenderingContext2D, ...a: unknown[]) { if (this.canvas.id === 'card') probe.cardImages++; return realImage.apply(this, a); } as typeof proto.drawImage;

    const spy = (obj: object | undefined, name: string, label: string) => {
      const real = obj && (obj as Record<string, unknown>)[name];
      if (typeof real !== 'function') return;
      Object.defineProperty(obj, name, { configurable: true, value(this: unknown, ...a: unknown[]) { probe.asked.push(label); return real.apply(this, a); } });
    };
    spy(Geolocation.prototype, 'getCurrentPosition', 'location');
    spy(Geolocation.prototype, 'watchPosition', 'location');
    spy(navigator.mediaDevices && Object.getPrototypeOf(navigator.mediaDevices), 'getUserMedia', 'camera');
    spy(navigator.mediaDevices && Object.getPrototypeOf(navigator.mediaDevices), 'getDisplayMedia', 'screen');
    spy(navigator.clipboard && Object.getPrototypeOf(navigator.clipboard), 'readText', 'clipboard');
    spy(navigator.clipboard && Object.getPrototypeOf(navigator.clipboard), 'read', 'clipboard');
    spy(typeof Notification === 'function' ? Notification : undefined, 'requestPermission', 'notifications');
    const realListen = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, ...rest: unknown[]) {
      if (/^device(motion|orientation)/.test(type)) probe.asked.push('motion');
      return (realListen as (...a: unknown[]) => void).call(this, type, ...rest);
    } as typeof realListen;

    // A share sheet that accepts everything, so the test sees exactly what the page hands it.
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: (d: ShareData) => { probe.shared.push({ ...d, files: (d.files ?? []).map((f) => `${f.name} ${f.type}`) }); return Promise.resolve(); },
    });
  });

  await load(page);
  await tour(page);

  // Section 06: type something private, look at it, play the visit back.
  await page.locator('#s6').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.mouse.move(300, 300); await page.mouse.move(700, 500, { steps: 25 });
  await page.locator('#secret').pressSequentially(CANARY, { delay: 5 });
  await page.locator('#reveal').click();
  await expect(page.locator('#masked')).toHaveText(CANARY);
  await page.locator('#play').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('ControlOrMeta+C');

  // Section 09: the card is redrawn after all of that, then downloaded and shared.
  await page.locator('#s9').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(600);
  const download = page.waitForEvent('download');
  await page.locator('#dlBtn').click();
  expect((await download).suggestedFilename()).toBe('miiror.png');
  await page.locator('#shareBtn').click();
  await page.locator('footer').scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);

  const probe = await page.evaluate(() => (window as unknown as { __probe: Probe }).__probe);
  const deviceId = (await page.locator('#devid').textContent())!;
  const logValues = await page.locator('#log .v').allTextContents();
  const employer = 'Example Corp';
  expect(deviceId).toMatch(/^[0-9A-F]{4}·[0-9A-F]{4}·[0-9A-F]{4}$/);
  await expect(page.locator('#says')).toContainText(`You're on ${employer}'s network.`);

  // Guardrail 1: requests.
  const origin = new URL(baseURL!).origin;
  const made = requests.map((r) => ({ r, url: new URL(r.url()) })).filter(({ url }) => url.protocol !== 'data:' && url.protocol !== 'blob:');
  expect(made.length).toBeGreaterThan(2);
  expect(made.filter(({ url }) => url.origin !== origin && !ONE_TIME.test(url.href)).map(({ url }) => url.href), 'requests to another host').toEqual([]);
  expect(made.filter(({ url }) => ONE_TIME.test(url.href)).length, 'one-time name requests').toBeLessThanOrEqual(1);
  expect(made.filter(({ r }) => (r.method() !== 'GET' && !isBeacon(r)) || r.postData() != null).map(({ r }) => `${r.method()} ${r.url()}`), 'requests with a body').toEqual([]);
  expect(made.filter(({ url }) => url.search !== '' || url.username !== '').map(({ url }) => url.href), 'requests with a query').toEqual([]);
  const allowed = allowedPaths();
  expect(allowed.length).toBeGreaterThan(4);
  expect(made.filter(({ url }) => url.origin === origin && (!allowed.includes(url.pathname) || url.hash !== '')).map(({ url }) => url.pathname + url.hash), 'paths the page has no reason to ask for').toEqual([]);
  expect(made.filter(({ url }) => url.pathname === '/api/readout')).toHaveLength(1);
  expect(sockets, 'web sockets').toEqual([]);
  const secrets = [CANARY, encodeURIComponent(CANARY), 'canary-7f3a', deviceId, encodeURIComponent(deviceId), deviceId.replaceAll('·', ''), employer, encodeURIComponent(employer), 'reduced-motion', 'forced-colors'];
  for (const { r, url } of made) {
    const sent = [url.href, decodeURIComponent(url.href), JSON.stringify(await r.allHeaders()), r.postData() ?? ''].join('\n');
    for (const s of secrets) expect(sent.includes(s), `${url.pathname} carries "${s}"`).toBe(false);
    expect(Object.keys(await r.allHeaders()).filter((h) => !BROWSER_HEADER.test(h)), `${url.pathname} sends a header the page set`).toEqual([]);
    if (url.pathname === '/api/readout') expect((await r.allHeaders()).accept).toBe('application/json');
  }

  // Guardrail 1: storage and the URL.
  expect(await page.evaluate(async () => ({
    local: localStorage.length, session: sessionStorage.length, cookie: document.cookie, name: window.name,
    idb: (await indexedDB.databases()).length, caches: (await caches.keys()).length,
    workers: (await navigator.serviceWorker.getRegistrations()).length,
  }))).toEqual({ local: 0, session: 0, cookie: '', name: '', idb: 0, caches: 0, workers: 0 });
  expect(await context.cookies()).toEqual([]);
  const here = new URL(page.url());
  expect([here.pathname, here.search, here.hash]).toEqual(['/', '', '']);
  for (const s of secrets) expect(decodeURIComponent(here.href).includes(s), `the address bar carries "${s}"`).toBe(false);
  // Links out carry a fixed tag and nothing about the visitor.
  const links = await page.locator('a[href^="http"]').evaluateAll((as) => [...new Set(as.map((a) => (a as HTMLAnchorElement).href))].sort());
  expect(links).toEqual(['https://cppa.ca.gov/data_broker_registry/', 'https://github.com/wiiveai/miiror', 'https://wiive.it/?ref=miiror', 'https://wiive.it/how?ref=miiror', 'https://www.openstreetmap.org/copyright']);

  // Guardrail 4: nothing asked the browser for a prompt. This visit never pressed a permission button.
  expect(probe.asked, 'permission-gated reads with no button press').toEqual([]);
  await expect(page.locator('#permN')).toHaveText('0');

  // Guardrails 7 and 8: the card.
  expect(probe.card.length).toBeGreaterThan(8);
  expect(probe.card.filter((t) => !CARD_TEXT.some((re) => re.test(t))), 'text on the card that is not a fixed word or a bare count').toEqual([]);
  // The last drawing, word for word: the fixed copy, the count the page itself shows, and the 0. A bare number that isn't that count fails.
  const signalsRead = (await page.locator('#chipN').textContent())!;
  expect(Number(signalsRead)).toBeGreaterThan(10);
  expect(probe.card.slice(probe.card.lastIndexOf('miiror')), 'the card as last drawn')
    .toEqual(['miiror', 'Trackable', 'without a', 'single cookie.', signalsRead, 'signals read about me', '0', 'cookies used', 'See yours at miiror.com']);
  expect(probe.cardImages, 'images drawn onto the card').toBe(0);
  const offCard = [CANARY, 'canary', deviceId, employer, 'Example', 'Dallas', 'Texas', 'United States', 'reduce', 'forced', ...deviceId.split('·'), ...logValues.filter((v) => v.length > 3)];
  for (const s of offCard) expect(probe.card.some((t) => t.includes(s)), `the card shows "${s}"`).toBe(false);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __probe: Probe }).__probe.shared))
    .toEqual([{ text: 'Trackable without a single cookie. https://miiror.com/?from=share', files: ['miiror.png image/png'] }]);

  expect(errors).toEqual([]);
});

test('location is asked for once, and only by the button', async ({ page, context }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __geo: number };
    w.__geo = 0;
    const real = Geolocation.prototype.getCurrentPosition;
    Geolocation.prototype.getCurrentPosition = function (...a) { w.__geo++; return real.apply(this, a); };
  });
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 0, longitude: 0, accuracy: 12 });
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  await load(page);
  await tour(page, 120);
  expect(await page.evaluate(() => (window as unknown as { __geo: number }).__geo)).toBe(0);
  const before = requests.length;
  await page.locator('#geoBtn').click();
  await expect(page.locator('#ringLabel')).toHaveText('± 12 m');
  expect(await page.evaluate(() => (window as unknown as { __geo: number }).__geo)).toBe(1);
  await page.waitForTimeout(500);
  expect(requests.slice(before), 'requests made after the position arrived').toEqual([]);
});

import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
];
const SECTIONS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'];

const TOKEN = '0123456789abcdef0123456789abcdef01234567';
/** The one-time name: the only host besides the page's own that the page may ask for. Nothing listens there in dev. */
const ONE_TIME = /^https:\/\/[0-9a-f]{40}\.d\.localhost\/x$/;
const answerOneTimeName = (page: Page) => page.route(ONE_TIME, (route) => route.fulfill({ status: 204 }));

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

/** Collects everything the test must fail on: console errors, page errors, and requests that leave the dev server. */
async function watch(page: Page, origin: string) {
  const errors: string[] = [], foreign: string[] = [], api: string[] = [], bodies: string[] = [];
  await answerOneTimeName(page);
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.protocol === 'data:' || url.protocol === 'blob:') return;
    if (ONE_TIME.test(r.url())) { api.push(`${r.method()} one-time name`); return; }
    if (url.origin !== origin) foreign.push(r.url());
    if (url.pathname.startsWith('/api/')) api.push(`${r.method()} ${url.pathname}${url.search}`);
    if (r.postData()) bodies.push(`${url.pathname}: ${r.postData()}`);
  });
  return { errors, foreign, api, bodies };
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
      const seen = await watch(page, new URL(baseURL!).origin);
      await page.goto('/');
      await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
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

      await expect(page.locator('#logTtl')).toContainText('daily totals');
      await expect(page.locator('#says')).toContainText('Example DNS sees every site you visit.');

      expect([...seen.api].sort(), 'the page makes exactly these calls, each once').toEqual([
        `GET /api/dns/${TOKEN}`, 'GET /api/readout', 'GET /api/trace', 'GET one-time name', 'POST /api/count/section07', 'POST /api/count/visit',
      ]);
      expect(seen.bodies, 'no request carries a body').toEqual([]);
      expect(seen.foreign, 'requests to other hosts').toEqual([]);
      expect(seen.errors, 'console errors').toEqual([]);
    });
  });
}

test.describe('desktop behaviour', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('shows the rows the fixture readout fills, and no "live" or "sample" tags', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
    const keys = await page.locator('#log .k').allTextContents();
    expect(keys.slice(0, 3)).toEqual(['network address', 'network owner', 'handshake']);
    await expect(page.locator('#log')).toContainText('203.0.113.');
    await expect(page.locator('#stepNet')).toContainText("It's about 40 km wide.");
    await expect(page.locator('#hops li')).toHaveText(['1Example NetDallas', '2Example Backbone1.8 ms away', '42001:db8:aa:▒:▒:▒:▒:▒3.2 ms away', '6You']);
    await expect(page.locator('#stack')).toContainText('looks like macOS, a guess.');
    await expect(page.locator('#timeMsg')).toContainText("you're within about 6 km");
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
      const asked: string[] = [];
      page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/') || ONE_TIME.test(r.url())) asked.push(`${r.method()} ${u.pathname}`); });
      await page.route('**/api/readout', (route) => route.fulfill(fulfil));
      // An edge that read nothing has no route either. The dev server would answer with its fixture.
      await page.route('**/api/trace', (route) => route.fulfill({ status: 503 }));
      await page.goto('/');
      await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
      const keys = await page.locator('#log .k').allTextContents();
      expect(keys).not.toContain('network address');
      expect(keys).not.toContain('network owner');
      expect(keys).not.toContain('handshake');
      expect(keys[0]).toBe('time zone');
      await expect(page.locator('#stepNet')).toBeHidden();
      await expect(page.locator('#stepTime')).toBeHidden();
      await expect(page.locator('#route')).toBeHidden();
      await expect(page.locator('#stack')).toHaveCount(0);
      await expect(page.locator('#stepGeo')).toBeVisible();
      await expect(page.locator('#says')).not.toContainText('network.');
      await expect(page.locator('#says')).not.toContainText('sees every site you visit');
      await expect(page.locator('#kv')).not.toContainText('handshake signature');
      await expect(page.locator('#theirs')).not.toContainText('network owner');
      await expect(page.locator('#logTtl')).not.toContainText('hours');
      await expect(page.locator('#logTtl')).toContainText('daily totals');
      await page.locator('#s2').evaluate((el) => el.scrollIntoView());
      await page.mouse.wheel(0, 500);
      await page.waitForTimeout(400);
      await expect(page.locator('#ring')).not.toHaveClass(/on/);
      // The visit is still counted. Nothing asks for a trace or a DNS answer the page has no token for.
      expect(asked.filter((a) => !a.endsWith('/api/readout')).sort()).toEqual(name === 'no edge at all' ? ['POST /api/count/visit'] : ['GET /api/trace', 'POST /api/count/visit']);
      expect(errors).toEqual([]);
    });
  }

  test('keeps the hesitation label, the tab-away toast, the wipe button and the agent-vs-wiive panel', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });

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
    await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
    for (const id of SECTIONS) { await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView()); await page.waitForTimeout(100); }
    expect(await page.evaluate(() => (window as unknown as { __geoCalls: number }).__geoCalls)).toBe(0);
    await page.locator('#geoBtn').click();
    await expect(page.locator('#ringLabel')).toHaveText('± 12 m');
    expect(await page.evaluate(() => (window as unknown as { __geoCalls: number }).__geoCalls)).toBe(1);
  });
});

test.describe('the calls that follow the readout', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  const ready = async (page: Page, path = '/') => { await answerOneTimeName(page); await page.goto(path); await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 }); };

  for (const status of [429, 503]) {
    test(`hides the route on ${status}`, async ({ page }) => {
      await page.route('**/api/trace', (route) => route.fulfill({ status, headers: { 'Retry-After': '600' } }));
      let traces = 0;
      page.on('request', (r) => { if (new URL(r.url()).pathname === '/api/trace') traces++; });
      await ready(page);
      await expect(page.locator('#says')).toContainText('Example DNS sees every site you visit.');
      await expect(page.locator('#route')).toBeHidden();
      await expect(page.locator('#hops li')).toHaveCount(0);
      expect(traces, 'no retry').toBe(1);
    });
  }

  test('hides the route on a network error', async ({ page }) => {
    await page.route('**/api/trace', (route) => route.abort());
    await ready(page);
    await expect(page.locator('#says')).toContainText('Example DNS sees every site you visit.');
    await expect(page.locator('#route')).toBeHidden();
  });

  test('hides the DNS line when the edge names no provider, and when the lookup never arrives', async ({ page }) => {
    await page.route('**/api/dns/*', (route) => route.fulfill(json({ resolverMasked: '198.51.100.▒▒▒' })));
    await ready(page);
    await expect(page.locator('#route')).toBeVisible();
    await expect(page.locator('#says')).not.toContainText('sees every site you visit');

    let asks = 0;
    await page.unroute('**/api/dns/*');
    await page.route('**/api/dns/*', (route) => { asks++; return route.fulfill({ status: 204 }); });
    await ready(page);
    await expect.poll(() => asks).toBe(4);
    await page.waitForTimeout(300);
    expect(asks, '1 ask and 3 retries').toBe(4);
    await expect(page.locator('#says')).not.toContainText('sees every site you visit');
  });

  test('prints "macOS or iOS" whole, and labels the hop count a guess', async ({ page }) => {
    await page.route('**/api/readout', (route) => route.fulfill(json({ v: 1, ms: 1, tcp: { os: 'macOS or iOS', hops: 1, rttMs: 39, distanceKm: 2600 } })));
    await ready(page);
    await expect(page.locator('#stack')).toContainText('looks like macOS or iOS, a guess.');
    await expect(page.locator('#timeMsg')).toContainText("you're within about 2600 km");
    await page.locator('#s2').evaluate((el) => el.scrollIntoView());
    await page.mouse.wheel(0, 300);
    await expect(page.locator('#pings')).toHaveText('39 ms round trip · 1 hop, a guess');
  });

  test('counts a visit, section 07, a share tap, a wiive click and a shared link, each once and with no body', async ({ page }) => {
    const beacons: string[] = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith('/api/count/')) beacons.push(`${r.method()} ${u.pathname}${u.search} ${r.postData() ?? ''}`.trim());
    });
    await ready(page, '/?from=share');
    await expect.poll(() => beacons).toEqual(['POST /api/count/visit', 'POST /api/count/shared']);

    for (let i = 0; i < 2; i++) {
      await page.locator('#s7').evaluate((el) => el.scrollIntoView());
      await page.mouse.wheel(0, 200);
      await page.waitForTimeout(200);
      await page.locator('#s1').evaluate((el) => el.scrollIntoView());
      await page.mouse.wheel(0, -200);
      await page.waitForTimeout(200);
    }
    await expect.poll(() => beacons).toContain('POST /api/count/section07');

    await page.locator('#shareBtn').click();
    await page.locator('#shareBtn').click();
    await page.locator('#dlBtn').evaluate((el) => el.addEventListener('click', (e) => e.stopImmediatePropagation(), true));
    await expect.poll(() => beacons).toContain('POST /api/count/share');

    // A right click opens a menu and goes nowhere: not counted.
    await page.locator('#s7 .cta a').first().click({ button: 'right' });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    expect(beacons).not.toContain('POST /api/count/wiive');

    // Don't leave the page: the click is what's counted.
    await page.evaluate(() => document.addEventListener('click', (e) => e.preventDefault(), true));
    await page.locator('#s7 .cta a').first().click();
    await page.locator('#s7 .cta a').last().click();
    await page.locator('footer nav a').last().click();
    await page.locator('footer nav a').first().click();
    await expect.poll(() => beacons).toContain('POST /api/count/wiive');
    await page.waitForTimeout(300);

    expect([...beacons].sort()).toEqual(['POST /api/count/section07', 'POST /api/count/share', 'POST /api/count/shared', 'POST /api/count/visit', 'POST /api/count/wiive']);
  });

  test('sends no "shared" count without the marker', async ({ page }) => {
    const beacons: string[] = [];
    page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/count/')) beacons.push(u.pathname); });
    await ready(page, '/?from=elsewhere');
    await expect(page.locator('#hops li')).not.toHaveCount(0);
    expect(beacons).toEqual(['/api/count/visit']);
  });

  test('keeps what the edge answers off the share card and out of the URL, storage and every request', async ({ page }) => {
    // Values that appear nowhere else, so finding one anywhere but the page is a leak.
    const MARKS = ['Resolver-Mark-7Q', '198.51.100.77', 'Owner-Mark-4Z', 'City-Mark-9K', '192.0.2.55', 'Stack-Mark-2X'];
    await page.addInitScript(() => {
      const w = window as unknown as { __drawn: string[]; __shared: string[] };
      w.__drawn = []; w.__shared = [];
      const fill = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (text: string, ...rest: [number, number, number?]) { if (this.canvas.id === 'card') w.__drawn.push(text); return fill.call(this, text, ...rest); };
      navigator.canShare = () => true;
      navigator.share = async (data?: ShareData) => { w.__shared.push(JSON.stringify({ text: data?.text, url: data?.url, title: data?.title, files: data?.files?.map((f) => f.name) })); };
    });
    const sent: string[] = [];
    page.on('request', (r) => sent.push(`${r.url()} ${r.postData() ?? ''} ${JSON.stringify(r.headers())}`));
    await page.route('**/api/readout', (route) => route.fulfill(json({ v: 1, ms: 1, dns: { token: TOKEN }, tcp: { os: MARKS[5], hops: 3, rttMs: 4, distanceKm: 270 }, logTtlHours: 24 })));
    await page.route('**/api/dns/*', (route) => route.fulfill(json({ provider: MARKS[0], resolverMasked: MARKS[1] })));
    await page.route('**/api/trace', (route) => route.fulfill(json({ v: 1, ms: 1, route: { reached: true, hops: [{ n: 1, owner: MARKS[2], city: MARKS[3], addrMasked: MARKS[4], rttMs: 1 }, { n: 2, addrMasked: MARKS[4], rttMs: 2 }, { n: 3, you: true }] } })));
    await ready(page);
    const url = page.url();

    // They are on the page.
    await expect(page.locator('#says')).toContainText(`${MARKS[0]} sees every site you visit.`);
    await expect(page.locator('#hops')).toContainText(MARKS[2]);
    await expect(page.locator('#hops')).toContainText(MARKS[3]);
    await expect(page.locator('#hops')).toContainText(MARKS[4]);
    await expect(page.locator('#stack')).toContainText(`${MARKS[5]}, a guess`);

    for (const id of SECTIONS) { await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView()); await page.mouse.wheel(0, 300); await page.waitForTimeout(150); }
    await page.waitForTimeout(400);
    await page.locator('#shareBtn').click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __shared: string[] }).__shared.length)).toBe(1);

    const out = await page.evaluate(async () => {
      const w = window as unknown as { __drawn: string[]; __shared: string[] };
      const store = (s: Storage) => Object.entries({ ...s }).flat();
      return {
        drawn: w.__drawn, shared: w.__shared, cookie: document.cookie, title: document.title,
        local: store(localStorage), session: store(sessionStorage),
        dbs: (await indexedDB.databases()).map((d) => d.name), caches: await caches.keys(),
      };
    });
    expect(out.drawn.length, 'the card was drawn').toBeGreaterThan(5);
    expect(out.shared).toEqual([JSON.stringify({ text: 'Trackable without a single cookie. https://miiror.com/?from=share', files: ['miiror.png'] })]);
    expect(page.url(), 'the URL never changes').toBe(url);
    expect({ cookie: out.cookie, local: out.local, session: out.session, dbs: out.dbs, caches: out.caches }).toEqual({ cookie: '', local: [], session: [], dbs: [], caches: [] });
    const places = { card: out.drawn.join('\n'), share: out.shared.join('\n'), url: page.url(), title: out.title, requests: sent.join('\n') };
    for (const [place, text] of Object.entries(places)) for (const mark of MARKS) expect(text, `${mark} in ${place}`).not.toContain(mark);
  });

  test('hides the route when no router answered', async ({ page }) => {
    await page.route('**/api/trace', (route) => route.fulfill(json({ v: 1, ms: 1, route: { reached: false, hops: [{ you: true }] } })));
    await ready(page);
    await expect(page.locator('#says')).toContainText('Example DNS sees every site you visit.');
    await expect(page.locator('#route')).toBeHidden();
  });

  test('names the dataset under the route and the DNS line', async ({ page }) => {
    await ready(page);
    await expect(page.locator('#routeSrc')).toHaveText('Owners and cities from fixture location database, 2026-12.');
    await expect(page.locator('#says')).toContainText('We name its network from fixture location database, 2026-12.');
  });
});

// The policy the edge sends, read from its source, plus the one directive dnsHandler adds for the one-time names.
const edgeCsp = (): string => {
  const go = readFileSync(new URL('../../edge/server/server.go', import.meta.url), 'utf8');
  const lines = /const csp = ((?:"[^"]*"[ +\n\t]*)+)/.exec(go)?.[1].match(/"[^"]*"/g) ?? [];
  const policy = lines.map((l) => l.slice(1, -1)).join('');
  if (!policy.includes("default-src 'self'")) throw new Error('csp not found in edge/server/server.go');
  return `${policy}; connect-src 'self' https://*.d.localhost`;
};

for (const vp of VIEWPORTS) {
  test.describe(`${vp.name}, under the edge's Content-Security-Policy`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test('shows the route, the packet guess and the DNS line, sends the beacons, and long names fit', async ({ page, baseURL }) => {
      const LONG = 'EXAMPLE-LONG-NETWORK-NAME-AS64500 - Example Cable Communications Holdings, LLC';
      const violations: string[] = [];
      await page.exposeFunction('__violation', (v: string) => { violations.push(v); });
      await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __violation: (v: string) => void }).__violation(`${e.violatedDirective} ${e.blockedURI}`)));
      const seen = await watch(page, new URL(baseURL!).origin);
      const policy = edgeCsp();
      await page.route('**/*', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': policy } });
      }, { times: 1 });
      await page.route('**/api/trace', (route) => route.fulfill(json({ v: 1, ms: 1, route: { reached: false, hops: [
        { n: 1, owner: LONG, city: 'Example-City-With-A-Very-Long-Unbroken-Name', addrMasked: '192.0.2.▒▒▒', rttMs: 0.4 },
        { n: 2, addrMasked: '2001:db8:aaaa:bbbb:▒:▒:▒:▒', rttMs: 0.04 },
        { n: 3, owner: 'NOSPACES'.repeat(9), rttMs: 3 }, { you: true }] } })));
      await page.route('**/api/dns/*', (route) => route.fulfill(json({ provider: LONG })));
      await page.goto('/');
      await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
      await expect(page.locator('#hops li')).toHaveCount(4);
      await expect(page.locator('#hops li').nth(1)).toContainText('under 0.1 ms away');
      await expect(page.locator('#stack')).toContainText('a guess');
      await expect(page.locator('#says')).toContainText(`${LONG} sees every site you visit.`);
      for (const id of SECTIONS) {
        await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView());
        await page.mouse.wheel(0, 300);
        await page.waitForTimeout(250);
        expect(await overflow(page), `overflow in ${id}`).toEqual([]);
      }
      await expect.poll(() => seen.api).toContain('POST /api/count/section07');
      expect(seen.api).toContain('GET one-time name');
      expect(seen.api).toContain('POST /api/count/visit');
      expect(violations, 'requests the policy refused').toEqual([]);
      expect(seen.foreign).toEqual([]);
      // The dev server's own reload socket is not part of the page, and it doesn't connect under this policy.
      expect(seen.errors.filter((e) => !/vite|WebSocket/i.test(e))).toEqual([]);
    });
  });
}

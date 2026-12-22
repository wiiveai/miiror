import { expect, test, type Page } from '@playwright/test';
import { edgeCsp, servedCsp } from '../edge-headers';
import { expectAllData, load, overflow, SECTIONS, tour, watchErrors } from '../lib';

// WII-6824: the built page works under the edge's Content-Security-Policy.
// web/dist is served by e2e/serve-dist.ts with the policy read out of edge/server/server.go. Any violation fails the run.

test.use({ viewport: { width: 1440, height: 900 } });

type Violation = { directive: string; blocked: string; sample: string };

/** Collects violations two ways: the browser's own event, and its console message. */
async function watchCsp(page: Page) {
  const logged: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy|Content-Security-Policy/i.test(m.text())) logged.push(m.text()); });
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: Violation[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push({ directive: e.effectiveDirective, blocked: e.blockedURI, sample: e.sample }));
  });
  return async () => [...await page.evaluate(() => (window as unknown as { __csp: Violation[] }).__csp), ...logged];
}

test('the page is served with the policy in edge/server/server.go and the one directive for its one-time names', async ({ page }) => {
  const res = await page.goto('/');
  expect(res!.headers()['content-security-policy']).toBe(servedCsp());
  expect(servedCsp()).toBe(`${edgeCsp()}; connect-src 'self' https://*.d.localhost`);
  expect(edgeCsp()).toBe("default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  for (const path of ['/api/readout', '/missing']) {
    expect((await page.request.get(path)).headers()['content-security-policy'], path).toBe(servedCsp());
  }
});

test('this run would catch a violation: an inline script is refused and reported', async ({ page }) => {
  const violations = await watchCsp(page);
  await load(page);
  await page.evaluate(() => {
    const s = document.createElement('script'); s.textContent = 'window.__inline = 1'; document.head.append(s);
    const i = document.createElement('img'); i.src = 'https://tracker.example/pixel.gif'; document.body.append(i);
  });
  await expect.poll(async () => (await violations()).length).toBeGreaterThanOrEqual(2);
  expect(await page.evaluate(() => (window as unknown as { __inline?: number }).__inline)).toBeUndefined();
});

for (const [name, init] of [
  ['with WebGL', null],
  ['on the still 2D layer', () => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return /webgl/.test(type) ? null : (real as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof real;
  }],
] as const) {
  test(`every section works under the policy with no violation, ${name}`, async ({ page }) => {
    const errors = watchErrors(page), violations = await watchCsp(page);
    if (init) await page.addInitScript(init);
    await load(page);
    await tour(page);
    await expectAllData(page);

    // Everything a visitor can press: location, replay, typing, reveal, the drop zone, download, share, wipe.
    await page.locator('#geoBtn').click();
    await page.locator('#s6').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.mouse.move(300, 300); await page.mouse.move(600, 500, { steps: 20 });
    await page.locator('#play').click();
    await page.locator('#secret').pressSequentially('user-A types here', { delay: 5 });
    await page.locator('#reveal').click();
    await expect(page.locator('#masked')).toHaveText('user-A types here');
    await page.locator('#s9').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    const download = page.waitForEvent('download');
    await page.locator('#dlBtn').click();
    expect((await download).suggestedFilename()).toBe('miiror.png');
    await page.locator('#shareBtn').click();
    await page.locator('#wipe').click();
    await expect(page.locator('#wipe')).toBeDisabled();

    expect(await violations(), 'Content-Security-Policy violations').toEqual([]);
    expect(errors).toEqual([]);
  });
}

// What ships, at both sizes the design is drawn for, each way the particle layer can run. Nothing is wider than the screen.
const noWebGl = () => {
  const real = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
    return /webgl/.test(type) ? null : (real as (...a: unknown[]) => unknown).call(this, type, ...rest);
  } as typeof real;
};
for (const vp of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  for (const [name, reduce, still] of [['WebGL', false, false], ['no WebGL', false, true], ['reduced motion', true, false], ['reduced motion and no WebGL', true, true]] as const) {
    test.describe(`${vp.width} x ${vp.height}, ${name}`, () => {
      test.use({ viewport: vp, contextOptions: { reducedMotion: reduce ? 'reduce' : 'no-preference' } });
      test('every section fits the screen under the policy, with no violation and no error', async ({ page }) => {
        const errors = watchErrors(page), violations = await watchCsp(page);
        if (still) await page.addInitScript(noWebGl);
        await load(page);
        await expect(page.locator(still ? '#gl2d' : '#gl')).toBeVisible();
        expect(await overflow(page), 'overflow at the top').toEqual([]);
        for (const id of SECTIONS) {
          await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView({ block: 'start' }));
          await page.mouse.wheel(0, vp.height * .6);
          await page.waitForTimeout(300);
          expect(await overflow(page), `overflow in ${id}`).toEqual([]);
        }
        await page.locator('footer').scrollIntoViewIfNeeded();
        await expect(page.locator('#logTtl')).toContainText('deleted within 24 hours');
        await expect(page.locator('#stepNet')).toContainText("It's about 40 km wide.");
        expect(await page.locator('#theirs li').count()).toBeGreaterThanOrEqual(8);
        expect(await overflow(page), 'overflow in the footer').toEqual([]);
        expect(await violations(), 'Content-Security-Policy violations').toEqual([]);
        expect(errors).toEqual([]);
      });
    });
  }
}

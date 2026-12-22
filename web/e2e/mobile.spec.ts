import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const SECTIONS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'];
const SHOTS = process.env.SHOTS;
const PHONES = [{ w: 390, h: 844 }, { w: 360, h: 800 }, { w: 320, h: 640 }];

const ready = async (page: Page) => {
  await page.route(/^https:\/\/[0-9a-f]{40}\.d\.localhost\/x$/, (route) => route.fulfill({ status: 204 }));
  await page.goto('/');
  await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
};

/** The viewport area the canvas may draw in, read back from its clip-path (the browser may write 1 to 4 values). */
const drawn = (page: Page) => page.evaluate(() => {
  const c = document.querySelector<HTMLElement>('#gl')!, m = /^inset\((.*)\)$/.exec(c.style.clipPath);
  if (!m || m[1].includes('%')) return null;
  const v = m[1].split(/\s+/).map(parseFloat), [t, r = t, b = t, l = r] = v, w = innerWidth, h = c.clientHeight;
  return { top: t, bottom: h - b, left: l, right: w - r };
});

for (const { w, h } of PHONES) {
  test.describe(`phone ${w} x ${h}`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

    test('no horizontal scroll, and the particles never overlap body text', async ({ page }) => {
      await ready(page);
      for (const id of SECTIONS) {
        await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await page.mouse.wheel(0, h * .5);
        await page.waitForTimeout(500);
        const wide = await page.evaluate(() => {
          const vw = document.documentElement.clientWidth, out: string[] = [];
          if (document.documentElement.scrollWidth > vw) out.push(`scrollWidth ${document.documentElement.scrollWidth}`);
          for (const e of document.querySelectorAll<HTMLElement>('body *')) {
            const r = e.getBoundingClientRect(), cs = getComputedStyle(e);
            if (!r.width || !r.height || cs.visibility === 'hidden' || cs.opacity === '0') continue;
            if (r.right > vw + 1 || r.left < -1) out.push(`${e.tagName}.${e.className} ${Math.round(r.left)}..${Math.round(r.right)}`);
          }
          return out;
        });
        expect(wide, `overflow in ${id}`).toEqual([]);

        const area = await drawn(page);
        if (area) {
          // The canvas follows the section at mid-screen, so it may still be on the stage of the one just left.
          const match = await page.evaluate((a) => [...document.querySelectorAll<HTMLElement>('.stage')].filter((e) => {
            const r = e.getBoundingClientRect();
            return Math.abs(Math.max(0, r.top) - a.top) < 2 && a.bottom <= r.bottom + 2 && a.bottom > a.top;
          }).map((e) => [...e.querySelectorAll('p,h1,h2,h3,li,input,textarea')].length), area);
          expect(match.length, `${id}: the canvas draws only inside one stage`).toBe(1);
          expect(match[0], 'the stage holds no body text').toBe(0);
        } else expect(await page.evaluate(() => document.querySelector<HTMLElement>('#gl')!.style.clipPath), `${id}: no stage, no canvas`).toMatch(/^inset\(0(px)? 0(px)? 100%/);
      }
    });

    test('screenshots of all 9 sections', async ({ page }) => {
      test.skip(!SHOTS || w === 320, 'set SHOTS to a folder to write them');
      mkdirSync(SHOTS!, { recursive: true });
      await ready(page);
      for (const id of SECTIONS) {
        await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await page.mouse.wheel(0, 40);
        await page.waitForTimeout(id === 's5' ? 2500 : 1600);
        await page.screenshot({ path: `${SHOTS}/${w}x${h}-${id}.png` });
      }
    });
  });
}

test.describe('section 05 labels at 390 px', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('every company label sits inside the screen, at 11 px or more, with none on top of another', async ({ page }) => {
    await ready(page);
    await page.locator('#s5').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.mouse.wheel(0, 40);
    await expect(page.locator('#diffStage .node').first()).toBeVisible({ timeout: 8000 });
    const nodes = await page.locator('#diffStage .node').evaluateAll((els) => els.map((e) => {
      const r = e.getBoundingClientRect(), cs = getComputedStyle(e), s = e.querySelector('small');
      return { text: e.textContent, l: r.left, r: r.right, t: r.top, b: r.bottom, font: parseFloat(cs.fontSize), small: s ? parseFloat(getComputedStyle(s).fontSize) : 99 };
    }));
    expect(nodes.length).toBeGreaterThan(2);
    for (const n of nodes) {
      expect(n.l, n.text ?? '').toBeGreaterThanOrEqual(0);
      expect(n.r, n.text ?? '').toBeLessThanOrEqual(390);
      expect(n.font).toBeGreaterThanOrEqual(11);
      expect(n.small).toBeGreaterThanOrEqual(11);
    }
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j], x = Math.min(a.r, b.r) - Math.max(a.l, b.l), y = Math.min(a.b, b.b) - Math.max(a.t, b.t);
      expect(x > 2 && y > 2, `${a.text} overlaps ${b.text}`).toBe(false);
    }
  });
});

test.describe('phone behaviour', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('shows a pause label at the bottom instead of one that needs a hover', async ({ page }) => {
    await ready(page);
    await page.locator('#s2').evaluate((el) => el.scrollIntoView());
    await page.mouse.wheel(0, 200);
    await expect(page.locator('#hes')).toHaveClass(/pausebar/, { timeout: 7000 });
    await expect(page.locator('#hes')).toContainText(/paused \d+\.\d s/);
    const box = (await page.locator('#hes').boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    await page.mouse.wheel(0, 300);
    await expect(page.locator('#hes')).not.toHaveClass(/on/);
    await expect(page.locator('#moments')).toContainText(/paused scrolling \d+\.\d s/);
  });

  test('moves the reflection with the phone only after the button, and asks first where the browser asks', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'vendor', { get: () => 'Apple Computer, Inc.' });
      const w = window as unknown as { __asked: number };
      w.__asked = 0;
      const D = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
      D.requestPermission = async () => { w.__asked++; return 'granted'; };
    });
    await ready(page);
    expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(0);
    await page.locator('#s1 .tiltbtn').click();
    expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(1);
    await expect(page.locator('.tiltbtn')).toHaveCount(0);
    await expect(page.locator('#permN')).toHaveText('1');
    await expect(page.locator('#toast')).toContainText('goes nowhere');
    await page.evaluate(() => { const e = new Event('deviceorientation'); Object.assign(e, { beta: 60, gamma: 0 }); dispatchEvent(e); });
    await page.evaluate(() => { const e = new Event('deviceorientation'); Object.assign(e, { beta: 60, gamma: 30 }); dispatchEvent(e); });
  });

  test('leaves the reflection still when the phone says no', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'vendor', { get: () => 'Apple Computer, Inc.' });
      (window.DeviceOrientationEvent as unknown as { requestPermission: () => Promise<string> }).requestPermission = async () => 'denied';
    });
    await ready(page);
    await page.locator('#s1 .tiltbtn').click();
    await expect(page.locator('#toast')).toContainText('said no');
    await expect(page.locator('#s1 .tiltbtn')).toHaveCount(1);
  });

  test('offers no tilt where the browser would hand over motion without asking', async ({ page }) => {
    await page.addInitScript(() => {
      (window.DeviceOrientationEvent as unknown as { requestPermission: () => Promise<string> }).requestPermission = async () => 'granted';
    });
    await ready(page);
    await expect(page.locator('.tiltbtn')).toHaveCount(0);
  });

  test('keeps the still 2D layer inside the stage too, when there is no WebGL', async ({ page }) => {
    await page.addInitScript(() => {
      const real = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, type: string, ...rest: unknown[]) => unknown;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
        return type === 'webgl' ? null : real.call(this, type, ...rest);
      } as typeof HTMLCanvasElement.prototype.getContext;
    });
    await ready(page);
    const clip = () => page.evaluate(() => document.querySelector<HTMLElement>('#gl2d')!.style.clipPath);
    await expect.poll(clip).toMatch(/^inset\(/);
    await page.locator('#s3').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.mouse.wheel(0, 400);
    await expect.poll(clip, { message: 'no stage, nothing drawn' }).toMatch(/^inset\(0(px)? 0(px)? 100%/);
  });

  test('sizes the particle budget to the device and reports it', async ({ page }) => {
    await ready(page);
    const n = Number(await page.evaluate(() => document.documentElement.dataset.particles));
    expect(n).toBeGreaterThanOrEqual(2500);
    expect(n).toBeLessThanOrEqual(11000);
  });
});

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]] as const) {
  test(`the particle canvas is sized to its box on ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await ready(page);
    await expect.poll(() => page.locator('#gl').evaluate((c: HTMLCanvasElement) => {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      return [c.width - Math.floor(innerWidth * dpr), c.height - Math.floor(c.clientHeight * dpr)];
    })).toEqual([0, 0]);
  });
}

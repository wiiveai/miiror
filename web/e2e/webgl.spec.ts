import { expect, test, type Page } from '@playwright/test';
import { expectAllData, load, painted, settled, tour, watchErrors } from './lib';

// WII-6824: with no WebGL, a lost context or a shader that won't build, the page is readable and every section shows its data.

test.use({ viewport: { width: 1440, height: 900 } });

const LINK_STATUS = 0x8B82, COMPILE_STATUS = 0x8B81;
const BROKEN: [name: string, init: (arg: number) => void, arg: number][] = [
  ['no WebGL at all', () => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return /webgl/.test(type) ? null : (real as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof real;
  }, 0],
  ['a browser that throws when asked for WebGL', () => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      if (/webgl/.test(type)) throw new Error('WebGL is blocked');
      return (real as (...a: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof real;
  }, 0],
  ["a shader that won't compile", (status) => {
    const real = WebGLRenderingContext.prototype.getShaderParameter;
    WebGLRenderingContext.prototype.getShaderParameter = function (s, p) { return p === status ? false : real.call(this, s, p); };
  }, COMPILE_STATUS],
  ["a program that won't link", (status) => {
    const real = WebGLRenderingContext.prototype.getProgramParameter;
    WebGLRenderingContext.prototype.getProgramParameter = function (s, p) { return p === status ? false : real.call(this, s, p); };
  }, LINK_STATUS],
  ['a context that is lost before the first frame', () => {
    const real = WebGLRenderingContext.prototype.isContextLost;
    WebGLRenderingContext.prototype.isContextLost = function () { return (this.canvas as HTMLCanvasElement).id === 'gl' ? true : real.call(this); };
  }, 0],
];

async function expectStill(page: Page) {
  await expect(page.locator('#gl2d')).toBeVisible();
  await expect(page.locator('#gl')).toBeHidden();
  await expect.poll(() => painted(page, '#gl2d')).toBeGreaterThan(500);
}

test('the test browser has WebGL, so the cases below are real', async ({ page }) => {
  await load(page);
  expect(await page.evaluate(() => !!document.createElement('canvas').getContext('webgl'))).toBe(true);
  await expect(page.locator('#gl')).toBeVisible();
  await expect(page.locator('#gl2d')).toHaveCount(0);
});

for (const [name, init, arg] of BROKEN) {
  test(`with ${name}, every section shows its data over a still 2D layer`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.addInitScript(init, arg);
    await load(page);
    await expectStill(page);
    await tour(page);
    await expectAllData(page);
    await expectStill(page);
    expect(errors).toEqual([]);
  });
}

test('the still layer holds still, and redraws when the section changes', async ({ page }) => {
  await page.addInitScript(BROKEN[0][1], 0);
  await load(page);
  await expectStill(page);
  const clip = { x: 760, y: 120, width: 600, height: 660 };
  const a = await settled(page, clip);
  await page.mouse.move(1000, 400); await page.mouse.move(1100, 500);
  await page.waitForTimeout(400);
  expect((await page.screenshot({ clip })).equals(a), 'nothing moves on its own or with the pointer').toBe(true);
  await page.locator('#s4').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.mouse.wheel(0, 300);
  await page.waitForTimeout(900);
  expect((await page.screenshot({ clip })).equals(a), 'section 04 draws its own shape').toBe(false);
});

test('a context lost mid-visit falls back to the still layer, and WebGL comes back when the context does', async ({ page }) => {
  const errors = watchErrors(page);
  await load(page);
  await expect(page.locator('#gl')).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { __lose: WEBGL_lose_context | null };
    w.__lose = document.querySelector<HTMLCanvasElement>('#gl')!.getContext('webgl')!.getExtension('WEBGL_lose_context');
    w.__lose!.loseContext();
  });
  await expectStill(page);
  await tour(page);
  await expectAllData(page);
  await expectStill(page);

  await page.evaluate(() => (window as unknown as { __lose: WEBGL_lose_context }).__lose.restoreContext());
  await expect(page.locator('#gl')).toBeVisible();
  await expect(page.locator('#gl2d')).toBeHidden();
  // The restored context draws again: the canvas isn't blank.
  const clip = { x: 760, y: 120, width: 600, height: 660 };
  await page.locator('#s1').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(800);
  const a = await page.screenshot({ clip });
  await page.waitForTimeout(400);
  expect((await page.screenshot({ clip })).equals(a), 'the particles are moving again').toBe(false);
  expect(errors).toEqual([]);
});

test.describe('with no 2D canvas either', () => {
  test('the page still reads: every row, no error', async ({ page }) => {
    const errors = watchErrors(page);
    await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
    await page.goto('/');
    await expect(page.locator('#log .row.id')).toBeVisible({ timeout: 15000 });
    await tour(page);
    await expect(page.locator('#stepNet')).toContainText("It's about 40 km wide.");
    expect(await page.locator('#says li').count()).toBeGreaterThanOrEqual(3);
    await expect(page.locator('#devid')).not.toBeEmpty();
    expect(await page.locator('#theirs li').count()).toBeGreaterThanOrEqual(8);
    await expect(page.locator('#logTtl')).toContainText('deleted within 24 hours');
    expect(errors).toEqual([]);
  });
});

test.describe('prefers-reduced-motion', () => {
  const clip = { x: 760, y: 120, width: 600, height: 660 };

  test('without it the particles never stop moving, so the next test measures something', async ({ page }) => {
    await load(page);
    await page.waitForTimeout(1500);
    const a = await page.screenshot({ clip });
    await page.waitForTimeout(400);
    expect(a.equals(await page.screenshot({ clip }))).toBe(false);
  });

  test.describe('reduce', () => {
    test.use({ contextOptions: { reducedMotion: 'reduce' } });

    test('the particles hold still on WebGL, pointer or no pointer', async ({ page }) => {
      const errors = watchErrors(page);
      await load(page);
      const a = await settled(page, clip);
      await page.mouse.move(900, 300); await page.mouse.move(1200, 600, { steps: 5 });
      await page.waitForTimeout(500);
      expect((await page.screenshot({ clip })).equals(a), 'the figure does not turn to follow the pointer').toBe(true);
      await page.waitForTimeout(500);
      expect((await page.screenshot({ clip })).equals(a), 'nothing drifts or twinkles').toBe(true);
      await expect(page.locator('#gl')).toBeVisible();
      await tour(page);
      await expectAllData(page);
      expect(errors).toEqual([]);
    });

    test('reveals crossfade: opacity changes over time, and nothing slides or grows', async ({ page }) => {
      await load(page);
      const row = await page.locator('#log .row').first().evaluate((el) => { const s = getComputedStyle(el); return [s.animationName, s.animationDuration]; });
      expect(row).toEqual(['fadein', '0.3s']);
      for (const sel of ['.say', '.steps li', '.pin', '.ring', '.toast', '.rail i', '.btn']) {
        const t = await page.locator(sel).first().evaluate((el) => { const s = getComputedStyle(el); return [s.transitionProperty, s.transitionDuration, s.transitionDelay]; });
        expect(t, sel).toEqual(['opacity, color, background-color', '0.3s', '0s']);
      }
      // A reveal in section 03 is partway through its fade a moment after it's switched on.
      await page.locator('#s3').evaluate((el) => el.scrollIntoView({ block: 'start' }));
      const say = page.locator('.say').first();
      await expect(say).toHaveClass(/on/);
      await say.evaluate((el) => el.classList.remove('on'));
      await page.waitForTimeout(450);
      const mid = await say.evaluate(async (el) => {
        el.classList.add('on');
        await new Promise((r) => setTimeout(r, 120));
        return Number(getComputedStyle(el).opacity);
      });
      expect(mid).toBeGreaterThan(.05);
      expect(mid).toBeLessThan(1);
    });
  });
});

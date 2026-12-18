import { expect, test } from '@playwright/test';
import { load } from '../lib';

// WII-6799: the real map under section 02 needs nothing the edge's Content-Security-Policy doesn't already allow.
// No worker, no wasm, no blob: tiles are fetched from this origin, unzipped by the browser and drawn on a canvas.

test.use({ viewport: { width: 1440, height: 900 } });

test('the map draws from the built page under the policy, with no violation', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy|Content-Security-Policy/i.test(m.text())) violations.push(m.text()); });
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.effectiveDirective} ${e.blockedURI}`));
  });
  await load(page);
  await page.locator('#s2').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  const canvas = page.locator('#s2 canvas.realmap');
  await expect(canvas).toHaveClass(/on/, { timeout: 15000 });
  await expect(canvas).toHaveAttribute('data-z', '10');
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let lit = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) lit++;
    return lit;
  })).toBeGreaterThan(2000);
  expect([...await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp), ...violations]).toEqual([]);
});

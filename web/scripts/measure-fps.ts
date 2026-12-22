// Usage: node scripts/measure-fps.ts [url]. Needs the dev server (pnpm dev) running.
// Scrolls the page for 12 s at 390 x 844 with the CPU slowed 1x, 4x and 6x and prints frames per second and the particle count.
// This is a desktop browser with a slowed CPU: it stands in for a phone and is not one. Real devices go in the PR by hand.
import { chromium } from '@playwright/test';

const url = process.argv[2] ?? 'http://localhost:5173/';
const SLOW = [{ name: 'iPhone 12 stand-in (1x)', rate: 1 }, { name: 'mid-range Android stand-in (4x)', rate: 4 }, { name: 'low-end Android stand-in (6x)', rate: 6 }];

const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-gpu-rasterization', '--ignore-gpu-blocklist'] });
for (const { name, rate } of SLOW) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await page.route(/\.d\.localhost/, (r) => r.fulfill({ status: 204 }));
  await page.addInitScript(() => {
    const w = window as unknown as { __dt: number[] };
    w.__dt = [];
    let last = 0;
    const tick = (now: number) => { if (last) w.__dt.push(now - last); last = now; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await page.goto(url);
  await page.waitForSelector('#log .row.id', { timeout: 20000 });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  await page.evaluate(() => { (window as unknown as { __dt: number[] }).__dt.length = 0; });
  const end = Date.now() + 12000;
  while (Date.now() < end) { await page.mouse.wheel(0, 90); await page.waitForTimeout(60); }
  const { dt, n } = await page.evaluate(() => ({ dt: (window as unknown as { __dt: number[] }).__dt, n: document.documentElement.dataset.particles }));
  const sorted = [...dt].sort((a, b) => a - b), q = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  const avg = dt.reduce((a, b) => a + b, 0) / dt.length;
  console.log(`${name}: ${n} particles, ${dt.length} frames, mean ${(1000 / avg).toFixed(1)} fps, median ${(1000 / q(.5)).toFixed(1)} fps, worst 5% ${(1000 / q(.95)).toFixed(1)} fps`);
  await ctx.close();
}
await browser.close();

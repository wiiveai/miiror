// Writes public/og.png, the one image every miiror.com link preview uses.
// It starts the dev server, draws scripts/og-draw.ts in a headless browser and saves the PNG.
// With the licensed fonts in public/fonts the image uses them. Without, it falls back to system type.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const path = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

const server = await createServer({ root: path('..'), server: { port: 4174, strictPort: true }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto('http://localhost:4174/');
  const png = await page.evaluate(async () => {
    const spec = '/scripts/og-draw.ts';
    const { drawPreview } = await import(/* @vite-ignore */ spec) as { drawPreview(c: HTMLCanvasElement): void };
    await Promise.all([document.fonts.load('800 46px "Pearl Agrandir"'), document.fonts.load('700 84px "Pearl Apercu"')]).catch(() => {});
    const canvas = document.createElement('canvas');
    drawPreview(canvas);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  writeFileSync(path('../public/og.png'), Buffer.from(png, 'base64'));
} finally {
  await browser.close();
  await server.close();
}

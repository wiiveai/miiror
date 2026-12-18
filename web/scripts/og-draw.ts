// The link preview image, 1200 x 630. It's the share card's art and headline with no numbers on it,
// so every link to miiror.com previews the same way for everyone. Runs in a browser: see gen-og.ts.
import { mulberry } from '../src/particles/rng';
import { genFigure } from '../src/particles/shapes/figure';

export function drawPreview(canvas: HTMLCanvasElement): void {
  const c = canvas.getContext('2d'); if (!c) return;
  const W = 1200, H = 630; canvas.width = W; canvas.height = H;
  c.fillStyle = '#0a0a0c'; c.fillRect(0, 0, W, H);
  const r = mulberry(2026), fig = genFigure(r, 9000, 2, .03);
  c.globalCompositeOperation = 'lighter';
  for (let i = 0; i < fig.length; i += 2) {
    const x = 930 + fig[i] * 250, y = 330 - fig[i + 1] * 250, h = (x * .0012 + y * .0008 + r() * .16) % 1;
    c.fillStyle = `hsla(${Math.round(h * 360)},90%,82%,${.25 + r() * .4})`; const s = .8 + r() * 2.2; c.fillRect(x, y, s, s);
  }
  c.globalCompositeOperation = 'source-over'; c.fillStyle = '#f2f2f4';
  c.font = '800 46px "Pearl Agrandir",Inter,Helvetica,sans-serif'; c.fillText('miiror', 72, 112);
  c.font = '700 84px "Pearl Apercu",Inter,Helvetica,sans-serif'; c.letterSpacing = '-3px';
  ['Trackable', 'without a', 'single cookie.'].forEach((l, i) => c.fillText(l, 72, 290 + i * 90));
  c.letterSpacing = '0px';
  c.font = '500 25px ui-monospace,Menlo,monospace'; c.fillStyle = 'rgba(242,242,244,.7)'; c.fillText('See yours at miiror.com', 72, 566);
}

import { mulberry } from '../particles/rng';
import { genFigure } from '../particles/shapes/figure';
import type { Signals } from '../signals';

/** A number and the words under it. */
export type Stat = [value: string, label: string];

/**
 * The share card, drawn in the browser. The art comes from a fixed seed, so it's the same for everyone.
 * It takes only the stats it's handed: no location, employer, device ID, typed text or accessibility settings.
 */
export function drawCard(card: HTMLCanvasElement, stats: readonly Stat[]): void {
  const c = card.getContext('2d'); if (!c) return;
  const Z = 1080; c.globalCompositeOperation = 'source-over'; c.fillStyle = '#0a0a0c'; c.fillRect(0, 0, Z, Z);
  const r = mulberry(2026), fig = genFigure(r, 9000, 2, .03);
  c.globalCompositeOperation = 'lighter';
  for (let i = 0; i < fig.length; i += 2) {
    const x = 760 + fig[i] * 330, y = 520 - fig[i + 1] * 330, h = (x * .0012 + y * .0008 + r() * .16) % 1;
    c.fillStyle = `hsla(${Math.round(h * 360)},90%,82%,${.25 + r() * .4})`; const s = .8 + r() * 2.4; c.fillRect(x, y, s, s);
  }
  c.globalCompositeOperation = 'source-over'; c.fillStyle = '#f2f2f4';
  c.font = '800 54px "Pearl Agrandir",Helvetica'; c.fillText('miiror', 72, 122);
  c.font = '700 92px "Pearl Apercu",Helvetica'; c.letterSpacing = '-3px';
  ['Trackable', 'without a', 'single cookie.'].forEach((l, i) => c.fillText(l, 72, 420 + i * 98));
  c.letterSpacing = '0px';
  let sx = 72;
  stats.forEach((s) => {
    c.font = '800 44px "Pearl Agrandir",Helvetica'; c.fillStyle = '#f2f2f4'; c.fillText(s[0], sx, 880); const w1 = c.measureText(s[0]).width;
    c.font = '400 25px "Pearl Apercu",Helvetica'; c.fillStyle = 'rgba(242,242,244,.7)'; c.fillText(s[1], sx, 922);
    sx += Math.max(w1, c.measureText(s[1]).width) + 56;
  });
  c.font = '500 25px ui-monospace,Menlo,monospace'; c.fillStyle = 'rgba(242,242,244,.7)'; c.fillText('See yours at miiror.com', 72, 1010);
}

/** What the card may carry: counts and one duration. Nothing that points back to a person. */
export function cardStats(signalsRead: number, geoSecs?: string): Stat[] {
  const stats: Stat[] = [[String(signalsRead), 'signals read about me'], ['0', 'cookies used']];
  if (geoSecs) stats.push([`${geoSecs} s`, 'to find my street']);
  return stats;
}

/**
 * Draws the card for this visit. Of everything the page has read, it takes 2 things:
 * how many signals there were, and the seconds to a location the visitor allowed. The rest never reaches the canvas.
 */
export function renderCard(card: HTMLCanvasElement, signals: Signals, signalsRead: number): void {
  drawCard(card, cardStats(signalsRead, signals.geoSecs));
}

import { mulberry } from '../particles/rng';
import { genFigure } from '../particles/shapes/figure';
import { safeStats } from './guard';

/** A number and the words under it. */
export type Stat = [value: string, label: string];

/**
 * The share card, drawn in the browser. The art comes from a fixed seed, so it's the same for everyone.
 * It takes only the stats it's handed: no location, employer, device ID, typed text or accessibility settings.
 */
function drawCard(card: HTMLCanvasElement, stats: readonly Stat[]): void {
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
  safeStats(stats).forEach((s) => {
    c.font = '800 44px "Pearl Agrandir",Helvetica'; c.fillStyle = '#f2f2f4'; c.fillText(s[0], sx, 880); const w1 = c.measureText(s[0]).width;
    c.font = '400 25px "Pearl Apercu",Helvetica'; c.fillStyle = 'rgba(242,242,244,.7)'; c.fillText(s[1], sx, 922);
    sx += Math.max(w1, c.measureText(s[1]).width) + 56;
  });
  c.font = '500 25px ui-monospace,Menlo,monospace'; c.fillStyle = 'rgba(242,242,244,.7)'; c.fillText('See yours at miiror.com', 72, 1010);
}

/**
 * Everything the card may be handed: one count and one duration. This type is the allowlist.
 * A location, an employer, a device ID, typed text or an accessibility setting has no field to travel in,
 * and tests/share.test.ts fails if a field is added here.
 */
export interface CardInput {
  /** How many signals the page has read. */
  signalsRead: number;
  /** Whole seconds to a location the visitor allowed. Unset until they press the button and say yes. */
  geoSecs?: string;
}

/**
 * The stats on the card. Every word is a constant from this file and every value is checked to be digits,
 * so a caller that gets past the type still can't put a string of its own on the canvas.
 */
export function cardStats(input: CardInput): Stat[] {
  const { signalsRead, geoSecs } = input;
  const stats: Stat[] = [];
  if (Number.isSafeInteger(signalsRead) && signalsRead >= 0 && signalsRead < 1000) stats.push([String(signalsRead), 'signals read about me']);
  stats.push(['0', 'cookies used']);
  if (typeof geoSecs === 'string' && /^\d{1,5}$/.test(geoSecs)) stats.push([`${geoSecs} s`, 'to find my street']);
  return stats;
}

/** Draws the card for this visit and returns the stats it drew. Nothing but a CardInput reaches the canvas. */
export function renderCard(card: HTMLCanvasElement, input: CardInput): Stat[] {
  const stats = cardStats(input);
  drawCard(card, stats);
  return stats;
}

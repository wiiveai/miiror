import { el, esc } from '../dom';
import type { Fingerprint } from './index';
import { DATASET } from './rarity';

export type Row = [key: string, value: string];
const A11Y_ROW = 'accessibility settings';

/** The table under the ID: each thing the ID hashes, then the accessibility settings, which it doesn't. */
export function printRows(fp: Fingerprint): Row[] {
  const rows: Row[] = fp.components.map((c) => [c.key, c.shown]);
  if (fp.a11y.length) rows.push([A11Y_ROW, `${fp.a11y.join(', ')}. Not in your ID. Shown here and sent nowhere.`]);
  return rows;
}

const HOW = {
  canvas: { differs: 'We read the drawing 2 times and got 2 answers.', altered: 'We drew 4 plain squares and they came back with the wrong colours.' },
  audio: { differs: 'We read the audio 2 times and got 2 answers.', altered: 'We rendered a flat signal and it came back changed.' },
} as const;

/**
 * What section 04 adds to the "signals read" count. The accessibility row is left out: that count is
 * printed on the share card, and a count that's 1 higher would carry the setting off the page (guardrails 7 and 8).
 */
const SAME: Record<string, string> = { 'fonts found': 'fonts', 'processor and memory': 'processor' };
export const countedRows = (rows: readonly Row[]): string[] => rows.filter((r) => r[0] !== A11Y_ROW).map((r) => SAME[r[0]] ?? r[0]);

/**
 * The rows that show the ID coming back. "After clearing cookies" holds everywhere: nothing is stored, so
 * there's nothing to clear. "Private window" was only checked in Chromium (e2e/fingerprint.spec.ts). Other
 * browsers add noise in private windows only, which drops 2 signals from the ID there, so the row is hidden.
 */
export const sameRows = (fp: Pick<Fingerprint, 'chromium'>): string[] =>
  ['Normal window', ...(fp.chromium ? ['Private window'] : []), 'After clearing cookies'];

/** The dare under the list. It names a private window only where `sameRows` does. */
export const checkLine = (fp: Pick<Fingerprint, 'chromium'>): string =>
  (fp.chromium ? 'Check us. Open this page in a private window and compare the ID.' : 'Check us. Clear your cookies, reload and compare the ID.');

/** Said under the table when the browser fights back. Null when both signatures read clean. It names the check that caught each one. */
export function noiseLine(fp: Pick<Fingerprint, 'canvas' | 'audio'>): string | null {
  const hit = (['canvas', 'audio'] as const).filter((k) => fp[k].noisy);
  if (!hit.length) return null;
  const both = hit.length > 1, kinds = hit.map((k) => fp[k].noisy as 'differs' | 'altered');
  const how = !both ? (kinds[0] === 'differs' ? 'We read it 2 times and got 2 answers.' : HOW[hit[0]].altered)
    : kinds.every((k) => k === 'differs') ? 'We read each 2 times and got 2 answers.'
      : hit.map((k, i) => HOW[k][kinds[i]]).join(' ');
  const what = hit.map((k) => (k === 'canvas' ? 'drawing' : 'audio')).join(' and ');
  return `Your browser adds noise to its ${what} signature${both ? 's' : ''}. ${how} That's your browser protecting you, so we left ${both ? 'them' : 'it'} out of the ID.`;
}

const nf = new Intl.NumberFormat('en-US');

export function rarityLines(fp: Pick<Fingerprint, 'rarity'>): { head: string; fine: string } | null {
  const r = fp.rarity;
  if (!r) return null;
  return {
    head: r.capped ? `About 1 in ${nf.format(r.oneIn)} browsers look like yours, or fewer.` : `About 1 in ${nf.format(r.oneIn)} browsers look like yours.`,
    // The bits are the study's average for each signal. Nothing here is looked up from the visitor's own values, and the line says so.
    fine: `An estimate, not a count. We read your ${list(r.used)}, but we can't look your values up. This is how far ${r.used.length > 1 ? 'those signals' : 'that signal'} narrowed a typical browser among the ${nf.format(DATASET.browsers)} in ${DATASET.name}'s ${DATASET.year} public study`
      + (r.used.length > 1 ? ', added up' : '') + (r.capped ? ", and it stops there: that study can't show anything rarer." : '.') + (r.used.length > 1 ? ' Those signals overlap, so it runs high.' : ''),
  };
}
const list = (xs: string[]): string => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0]);

/** Draws the noise line and the rarity estimate after `anchor`. Both are built here, so index.html stays as it was. */
export function renderExtras(anchor: Element, fp: Fingerprint): void {
  anchor.parentElement?.querySelectorAll('.fp-x').forEach((n) => n.remove());
  const noise = noiseLine(fp), rare = rarityLines(fp), out: HTMLElement[] = [];
  if (noise) out.push(el('p', 'fine fp-x fp-noise', esc(noise)));
  if (rare) out.push(el('p', 'rare fp-x', `${esc(rare.head)} <span class="tag">AN ESTIMATE</span>`), el('p', 'fine fp-x', esc(rare.fine)));
  anchor.after(...out);
}

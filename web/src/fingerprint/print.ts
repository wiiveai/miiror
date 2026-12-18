import { el, esc } from '../dom';
import type { Fingerprint } from './index';
import { DATASET } from './rarity';

export type Row = [key: string, value: string];

/** The table under the ID: each thing the ID hashes, then the accessibility settings, which it doesn't. */
export function printRows(fp: Fingerprint): Row[] {
  const rows: Row[] = fp.components.map((c) => [c.key, c.shown]);
  if (fp.a11y.length) rows.push(['accessibility settings', `${fp.a11y.join(', ')}. Not in your ID. Shown here and sent nowhere.`]);
  return rows;
}

/** Said under the table when the browser fights back. Null when both signatures read clean. */
export function noiseLine(fp: Pick<Fingerprint, 'canvas' | 'audio'>): string | null {
  const what = [fp.canvas.noisy && 'drawing', fp.audio.noisy && 'audio'].filter(Boolean);
  if (!what.length) return null;
  const twice = [fp.canvas.noisy, fp.audio.noisy].includes('differs');
  const how = twice ? 'We read it 2 times and got 2 answers.' : "We drew 4 plain squares and they came back with the wrong colours.";
  return `Your browser adds noise to its ${what.join(' and ')} signature${what.length > 1 ? 's' : ''}. ${how} That's your browser protecting you, so we left ${what.length > 1 ? 'them' : 'it'} out of the ID.`;
}

const nf = new Intl.NumberFormat('en-US');

export function rarityLines(fp: Pick<Fingerprint, 'rarity'>): { head: string; fine: string } | null {
  const r = fp.rarity;
  if (!r) return null;
  return {
    head: r.capped ? `About 1 in ${nf.format(r.oneIn)} browsers look like yours, or fewer.` : `About 1 in ${nf.format(r.oneIn)} browsers look like yours.`,
    fine: `An estimate, not a count. It adds up how far your ${list(r.used)} each narrowed the ${nf.format(DATASET.browsers)} browsers in ${DATASET.name}'s ${DATASET.year} public study`
      + (r.capped ? ", and stops there: that study can't show anything rarer." : '.') + ' Those signals overlap, so it runs high.',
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

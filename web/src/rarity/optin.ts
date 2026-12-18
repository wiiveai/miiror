import { el, esc } from '../dom';
import type { Readout } from '../readout/types.gen';
import { sendCount, validSalt, type Counted, type CountResult } from './count';

const nf = new Intl.NumberFormat('en-US');

/** Printed next to the button, before anything is sent. `days` is how long the edge says one salt lives. */
export const optInCopy = (days: number): string =>
  `Want a count, not an estimate? Press the button and your browser sends 1 thing: a SHA-256 hash of your device ID mixed with a salt. None of the signals above go with it. The server keeps a salted count for up to ${days} day${days === 1 ? '' : 's'}, then deletes it. Nothing is sent unless you press.`;

/** What the 2 numbers mean, and no more: they count hashes sent, and one browser can send its hash more than once. */
export function countLines(c: Counted): { head: string; fine: string } {
  return {
    head: c.same === 1 ? `Nobody else has sent this ID. It's 1 of ${nf.format(c.total)} counted.` : `This ID was sent ${nf.format(c.same)} times, out of ${nf.format(c.total)} counted.`,
    fine: 'A count of the visitors who pressed this button since the count last reset, not of everyone. It includes the press you just made, and any you made before.',
  };
}

export const failLine = (r: Exclude<CountResult, Counted>): string =>
  (r === 'stale' ? 'The count reset a moment ago, so nothing was counted. Reload the page to try again.' : "That didn't go through. Nothing was counted.");

/**
 * Draws the opt-in under the rarity estimate. Hidden when the edge sent no salt or the browser can't hash.
 * The only request is made inside the click handler.
 */
export function renderOptIn(anchor: Element, rarity: Readout['rarity'], id: string, send: typeof sendCount = sendCount): void {
  if (!rarity || !validSalt(rarity.salt) || !(rarity.rotatesDays >= 1) || !globalThis.crypto?.subtle) return;
  const box = el('div', 'optin fp-x');
  const says = el('p', 'fine', esc(optInCopy(rarity.rotatesDays)));
  const btn = el('button', 'btn ghost', 'Count my browser');
  btn.id = 'rarityBtn'; btn.type = 'button';
  const out = el('div', 'optin-out');
  out.setAttribute('aria-live', 'polite');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const r = await send(rarity.salt, id);
    if (typeof r === 'string') {
      out.innerHTML = `<p class="fine">${esc(failLine(r))}</p>`;
      btn.disabled = r === 'stale';
      return;
    }
    const lines = countLines(r);
    out.innerHTML = `<p class="rare">${esc(lines.head)} <span class="tag">A COUNT</span></p><p class="fine">${esc(lines.fine)}</p>`;
    btn.remove();
  });
  box.append(says, btn, out);
  anchor.after(box);
}

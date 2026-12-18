import { $ } from '../dom';
import type { Ctx } from './ctx';

/** What the server keeps: logs for as long as the edge says, and the daily totals. The rest never left the browser. */
export const footerLine = (h?: number): string =>
  `${h != null ? `Our server logs are deleted within ${h} hour${h === 1 ? '' : 's'}. ` : ''}Our server keeps daily totals, like how many visits, with nothing about you in them. Everything else on this page ran in your browser, and it's gone when you close the tab.`;

/** The footer: how long the edge keeps logs, as the edge reports it, and the wipe button. */
export function footer({ readout, recorder, particles }: Ctx, wipes: (() => void)[]): void {
  const h = readout?.logTtlHours;
  // The visit beacon goes out with or without a readout, so the totals sentence shows either way.
  $('#logTtl').textContent = footerLine(h);
  const btn = $<HTMLButtonElement>('#wipe');
  btn.addEventListener('click', () => {
    recorder.wipe(); wipes.forEach((w) => w());
    particles.wipe(); particles.puff(40);
    btn.textContent = 'Gone. Closing the tab does the same thing.'; btn.disabled = true;
  });
}

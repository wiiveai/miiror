import { $ } from '../dom';
import type { Ctx } from './ctx';

/** The footer: how long the edge keeps logs, as the edge reports it, and the wipe button. */
export function footer({ readout, recorder, particles }: Ctx, wipes: (() => void)[]): void {
  const h = readout?.logTtlHours;
  if (h != null) $('#logTtl').textContent = `Our server logs are deleted within ${h} hour${h === 1 ? '' : 's'}. Everything else on this page ran in your browser, and it's gone when you close the tab.`;
  const btn = $<HTMLButtonElement>('#wipe');
  btn.addEventListener('click', () => {
    recorder.wipe(); wipes.forEach((w) => w());
    particles.wipe(); particles.puff(40);
    btn.textContent = 'Gone. Closing the tab does the same thing.'; btn.disabled = true;
  });
}

import { $, el } from '../dom';
import type { Readout } from '../readout/types.gen';

/** What the visitor's first packet looks like, set against what their browser says. The value is printed as sent. */
export function stackLine(tcp: Readout['tcp'], browserOs: string): string | null {
  if (!tcp?.os) return null;
  const says = browserOs ? ` Your browser says ${browserOs}.` : '';
  return `The first packet you sent us looks like ${tcp.os}, a guess. We matched its shape against known systems.${says}`;
}

/** Adds the panel to 02's side column, only when the edge matched a signature. */
export function renderStack(tcp: Readout['tcp'], browserOs: string): boolean {
  const line = stackLine(tcp, browserOs);
  if (!line) return false;
  const panel = el('div', 'panel', '<h3>Your packets</h3><p style="color:var(--dim)"></p>');
  panel.id = 'stack';
  $('p', panel).textContent = line;
  $('#s2 .side').append(panel);
  return true;
}

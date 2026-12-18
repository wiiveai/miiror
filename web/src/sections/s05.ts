import { COMPANIES } from '../data/companies';
import { $, el, esc } from '../dom';
import type { Ctx, Section } from './ctx';

/** 05 Who else has it: the companies with code across the web, and the visitor flowing out to each. */
export function s05({ signals: S }: Ctx): Section {
  $('#refHead').textContent = S.ref ? `You came from ${S.ref}. Here's who watches sites like it.` : "We can't see where you came from. Here's a news site instead.";
  $('#refLede').textContent = `These ${COMPANIES.length} companies have code on news sites all over the web, and each one gets its own copy of you.`;
  $('#trk').innerHTML = COMPANIES.map((n) => `<li><b>${esc(n.n)}</b><span class="tag">${esc(n.c)}</span><span>${esc(n.what)}</span></li>`).join('');
  const st = $('#diffStage');
  COMPANIES.forEach((n) => {
    const d = el('div', 'node' + (n.y > .3 ? ' up' : ''), `${esc(n.n)}<small>${esc(n.c)}</small>`);
    d.style.setProperty('--x', String(n.x)); d.style.setProperty('--y', String(n.y)); st.append(d);
  });
  return {};
}

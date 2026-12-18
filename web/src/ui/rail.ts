import { $, $$, el, esc } from '../dom';

/** The numbered section index on the left edge. */
export function createRail(secs: HTMLElement[]): { setActive(sec: HTMLElement): void } {
  const rail = $('#rail');
  secs.forEach((s, i) => {
    rail.append(el('li', '', `<a href="#${s.id}"><i></i><span>${String(i + 1).padStart(2, '0')} ${esc(s.dataset.name)}</span></a>`));
  });
  const links = $$('a', rail);
  return { setActive(sec) { links.forEach((a, i) => a.classList.toggle('on', secs[i] === sec)); } };
}

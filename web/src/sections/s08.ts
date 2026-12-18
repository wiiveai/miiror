import { $ } from '../dom';
import type { Section } from './ctx';

/** 08 Go deeper. The drop zone takes the file's name and nothing else until the Meta reader lands. */
export function s08(): Section {
  const d = $('#drop');
  (['dragenter', 'dragover'] as const).forEach((e) => d.addEventListener(e, (ev) => { ev.preventDefault(); d.classList.add('over'); }));
  (['dragleave', 'drop'] as const).forEach((e) => d.addEventListener(e, (ev) => { ev.preventDefault(); d.classList.remove('over'); }));
  d.addEventListener('drop', (ev) => {
    const f = ev.dataTransfer?.files[0];
    if (f) d.textContent = `Got “${f.name}”. We can't read it yet. It hasn't left your machine.`;
  });
  return {};
}

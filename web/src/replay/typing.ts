import { $, el } from '../dom';

/**
 * Typing rhythm: the gaps between keys, drawn as bars. The words never leave the textarea.
 * Only timings and counts are kept, and only in this closure.
 */
export function createTyping(): { wipe(): void } {
  const ta = $<HTMLTextAreaElement>('#secret'), rh = $('#rhythm'), masked = $('#masked'), reveal = $('#reveal');
  const out = { keys: $('#tKeys'), del: $('#tDel'), rew: $('#tRew'), pause: $('#tPause') };
  let last = 0, keys = 0, del = 0, rew = 0, longest = 0, inDel = false, shown = false;
  const stats = () => {
    out.keys.textContent = String(keys); out.del.textContent = String(del); out.rew.textContent = String(rew);
    out.pause.textContent = (longest / 1000).toFixed(1);
  };
  const paint = () => { masked.textContent = shown ? ta.value : '•'.repeat(Math.min(ta.value.length, 220)); };

  ta.addEventListener('keydown', (e) => {
    if (e.key.length > 1 && e.key !== 'Backspace') return;
    const now = performance.now(), gap = last ? now - last : 0; last = now; keys++;
    const isDel = e.key === 'Backspace'; if (isDel) { del++; if (!inDel) rew++; } inDel = isDel;
    if (gap > longest) longest = gap;
    const b = el('i', isDel ? 'del' : ''); b.style.height = Math.max(4, Math.min(100, gap / 12)) + '%';
    rh.append(b); if (rh.children.length > 70) rh.firstChild?.remove();
    stats();
  });
  ta.addEventListener('input', paint);
  reveal.addEventListener('click', () => { shown = !shown; reveal.textContent = shown ? 'Hide it again' : 'Reveal what I typed (only you see it)'; paint(); });

  return { wipe() { ta.value = ''; rh.innerHTML = ''; last = keys = del = rew = longest = 0; inDel = false; paint(); stats(); } };
}

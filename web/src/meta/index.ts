import './meta.css';
import { el } from '../dom';
import { FAILS, FILE_TITLE, GUIDE, GUIDE_NOTE, GUIDE_TITLE, WORKER_FAIL } from './copy';
import type { MetaReport, MetaResult } from './parse';

// Section 08 path 1: the drop zone, the download guide beside it, and the list of businesses.
// The file is handed to a worker as a File handle. Its bytes are read there and go nowhere.

const SHOWN = 25;
const num = (n: number) => n.toLocaleString();
const day = (t: number | null) => (t === null ? '' : new Date(t * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }));

export interface MetaReader {
  /** Starts the worker ahead of the drop, so reading a file makes no request at all. */
  warm(): void;
  wipe(): void;
}

export function mountMeta(drop: HTMLElement): MetaReader {
  // The markup ships a bare drop zone. Wrap it so the guide sits beside it and the result below.
  const box = el('div', 'metabox');
  drop.before(box);
  const guide = el('div', 'metaguide');
  guide.id = 'metaguide';
  guide.append(el('h4', '', GUIDE_TITLE), el('ol', '', GUIDE.map((s) => `<li>${s}</li>`).join('')), el('p', 'fine', GUIDE_NOTE));
  const out = el('div', 'metaout');
  out.id = 'metaout';
  out.setAttribute('aria-live', 'polite');
  box.append(drop, guide, out);

  const input = el('input');
  input.type = 'file';
  input.id = 'metafile';
  input.accept = '.zip,.json,application/zip,application/json';
  input.multiple = true;
  input.hidden = true;
  const prompt = el('p', '', `Drop “${FILE_TITLE}” here, as the zip or the JSON file.`);
  const pick = el('button', 'btn ghost', 'Or pick the file');
  pick.type = 'button';
  pick.addEventListener('click', () => input.click());
  const note = el('p', 'fine', 'Your browser reads it. Not 1 byte is uploaded.');
  drop.replaceChildren(prompt, pick, input, note);

  let worker: Worker | null = null, job = 0;
  const warm = () => {
    if (worker) return worker;
    const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    w.addEventListener('message', (ev: MessageEvent<{ ready?: true; id?: number; result?: MetaResult }>) => {
      if (ev.data.ready) box.dataset.ready = '1';
      else if (ev.data.id === job && ev.data.result) show(ev.data.result);
    });
    w.addEventListener('error', (ev) => { ev.preventDefault(); if (worker === w) worker = null; w.terminate(); if (box.dataset.state === 'reading') say(WORKER_FAIL); });
    return (worker = w);
  };

  const say = (text: string) => {
    box.dataset.state = 'failed';
    const p = el('p', 'metafail');
    p.setAttribute('role', 'alert');
    p.textContent = text;
    out.replaceChildren(p);
  };

  const row = (cells: string[], tag: 'td' | 'th' = 'td') => {
    const tr = el('tr');
    // textContent, never innerHTML: the names come out of a file.
    tr.append(...cells.map((c) => { const td = el(tag); td.textContent = c; return td; }));
    return tr;
  };

  const report = (r: MetaReport) => {
    box.dataset.state = 'done';
    const head = el('p', 'metasum');
    if (!r.businesses.length) {
      head.textContent = 'The file is real, and it lists 0 businesses. Meta has nothing in it for this date range.';
      return out.replaceChildren(head);
    }
    const span = r.first !== null && r.last !== null ? `, from ${day(r.first)} to ${day(r.last)}` : '';
    head.textContent = `${num(r.businesses.length)} ${r.businesses.length === 1 ? 'business' : 'businesses'} sent Meta ${num(r.events)} ${r.events === 1 ? 'event' : 'events'} about you${span}.`;

    const table = el('table', 'metalist'), body = el('tbody');
    const thead = el('thead');
    thead.append(row(['Business', 'Events', 'First', 'Last'], 'th'));
    const fill = (n: number) => body.replaceChildren(...r.businesses.slice(0, n).map((b) => row([b.name, num(b.events), day(b.first), day(b.last)])));
    fill(SHOWN);
    table.append(thead, body);
    const wrap = el('div', 'metascroll');
    wrap.append(table);
    const nodes: HTMLElement[] = [head, wrap];
    if (r.businesses.length > SHOWN) {
      const more = el('button', 'btn ghost', `Show all ${num(r.businesses.length)}`);
      more.type = 'button';
      more.addEventListener('click', () => { fill(r.businesses.length); more.remove(); });
      nodes.push(more);
    }
    nodes.push(el('p', 'fine', 'Counts and dates are Meta\'s own, as written in your file. Read in this tab and held in memory only. Reload and it\'s gone.'));
    out.replaceChildren(...nodes);
  };

  const show = (r: MetaResult) => (r.ok ? report(r) : say(FAILS[r.code]));

  const read = (files: File[]) => {
    if (!files.length) return;
    box.dataset.state = 'reading';
    const p = el('p', 'fine');
    p.textContent = `Reading “${files[0].name}” in your browser.`;
    out.replaceChildren(p);
    try {
      warm().postMessage({ id: ++job, files });
    } catch {
      say(WORKER_FAIL);
    }
  };

  (['dragenter', 'dragover'] as const).forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add('over'); warm(); }));
  (['dragleave', 'drop'] as const).forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (ev) => read([...(ev.dataTransfer?.files ?? [])]));
  input.addEventListener('change', () => { read([...(input.files ?? [])]); input.value = ''; });

  return {
    warm: () => void warm(),
    wipe() { job++; delete box.dataset.state; out.replaceChildren(); },
  };
}

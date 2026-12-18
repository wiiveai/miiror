import { $, $$, el, esc, reducedMotion } from '../dom';
import type { Toast } from '../ui/toast';
import { momentsOf, type Moment } from './moments';
import { rr, type RrEvent } from './rr';

export interface Player {
  /** Redraws the list of moments and their ticks on the timeline. */
  renderMoments(): void;
  /** Stops the replay and empties the miniature. */
  clear(): void;
}

export const isTouch = (): boolean => matchMedia('(pointer: coarse)').matches;

const momentHtml = (m: Moment) => `${esc(m.lead)} ${m.bold ? `<b>${esc(m.bold)}</b>` : ''}${esc(m.tail)}`.replace(/ +/g, ' ').trim();

/**
 * The replay in section 06: the rrweb recording played at 4x over a miniature of this page, with the pointer trail.
 * The replay runs in a sandboxed frame with no scripts. The recording never leaves this tab.
 */
export function createPlayer(secs: HTMLElement[], dwell: Record<string, number>, toast: Toast): Player {
  const mini = $('#mini'), tl = $('#tl'), bar = $('i', tl), moments = $('#moments');
  let replayer: { destroy(): void; getCurrentTime(): number; pause(): void } | null = null;
  let frame = 0, running = false;

  const sectionAt = (y: number) => { let n: string | null = null; for (const s of secs) if (s.offsetTop <= y) n = s.dataset.name ?? null; return n; };
  const events = (): RrEvent[] => rr()?.events() ?? [];

  function renderMoments() {
    const evs = events(), list = momentsOf(evs, { touch: isTouch(), sectionAt }), slow = Object.entries(dwell).sort((a, b) => b[1] - a[1])[0];
    const items = list.slice(-7).map((m) => `<li>${momentHtml(m)}</li>`);
    if (slow) items.push(`<li>read “${esc(slow[0])}” slowest: <b>${slow[1].toFixed(0)} s</b></li>`);
    moments.innerHTML = items.join('') || `<li>Nothing yet. ${isTouch() ? 'Scroll and tap a bit.' : 'Move around a bit.'}</li>`;
    $$('u', tl).forEach((u) => u.remove());
    const total = evs.length ? evs[evs.length - 1].timestamp - evs[0].timestamp : 0;
    if (total > 0) for (const m of list) { const u = el('u'); u.style.left = (m.t / total * 100) + '%'; tl.append(u); }
  }

  function stop() {
    cancelAnimationFrame(frame); running = false;
    replayer?.destroy(); replayer = null;
    mini.replaceChildren(); mini.style.height = ''; bar.style.width = '0';
  }

  async function play() {
    if (running) return;
    const evs = events();
    if (evs.filter((e) => e.type === 3).length < 12) { toast(isTouch() ? 'Scroll and tap a bit first. There’s nothing to replay yet.' : 'Move around a bit first. There’s nothing to replay yet.'); return; }
    running = true;
    renderMoments();
    const [{ Replayer }] = await Promise.all([import('@rrweb/replay'), import('@rrweb/replay/dist/style.css')]);
    stop(); running = true;
    const r = new Replayer(evs as never, {
      root: mini, speed: reducedMotion() ? 40 : 4, skipInactive: false, showWarning: false, showDebug: false,
      mouseTail: { duration: 2000, lineCap: 'round', lineWidth: 10, strokeStyle: '#b9a8ff' },
    });
    replayer = r;
    const meta = r.getMetaData(), first = evs.find((e) => e.type === 4)?.data as { width: number; height: number } | undefined;
    const fit = () => {
      if (!first) return;
      const k = mini.clientWidth / first.width, wrap = r.wrapper as HTMLElement;
      wrap.style.transformOrigin = 'top left'; wrap.style.transform = `scale(${k})`; mini.style.height = `${first.height * k}px`;
    };
    fit();
    r.on('resize', fit);
    r.on('finish', () => { running = false; bar.style.width = '100%'; });
    r.play(0);
    (function tick() {
      if (replayer !== r) return;
      bar.style.width = Math.min(100, r.getCurrentTime() / Math.max(1, meta.totalTime) * 100) + '%';
      if (running) frame = requestAnimationFrame(tick);
    })();
  }

  $('#play').addEventListener('click', () => { void play(); });

  return { renderMoments, clear: stop };
}

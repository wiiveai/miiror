import { $, $$, el, esc, reducedMotion } from '../dom';
import type { Toast } from '../ui/toast';
import type { Point, Recorder } from './recorder';

export interface Player {
  /** Redraws the list of moments and their ticks on the timeline. */
  renderMoments(): void;
  /** Draws the page map with the viewport and pointer trail at one recorded point. */
  draw(idx?: number, arr?: Point[]): void;
  clear(): void;
}

/** The small replay of the visit in section 06. It stands in until rrweb lands. */
export function createPlayer(rec: Recorder, secs: HTMLElement[], dwell: Record<string, number>, toast: Toast): Player {
  const mini = $<HTMLCanvasElement>('#mini'), mc = mini.getContext('2d') as CanvasRenderingContext2D | null, tl = $('#tl'), bar = $('i', tl), moments = $('#moments');
  const docH = () => document.documentElement.scrollHeight;
  let playing = false;

  function renderMoments() {
    const slow = Object.entries(dwell).sort((a, b) => b[1] - a[1])[0];
    const items = rec.marks.slice(-7).map((m) => `<li>${m.text}</li>`);
    if (slow) items.push(`<li>read “${esc(slow[0])}” slowest: <b>${slow[1].toFixed(0)} s</b></li>`);
    moments.innerHTML = items.join('') || '<li>Nothing yet. Move around a bit.</li>';
    const total = performance.now() - rec.t0;
    $$('u', tl).forEach((u) => u.remove());
    rec.marks.forEach((m) => { const u = el('u'); u.style.left = (m.t / total * 100) + '%'; tl.append(u); });
  }

  function draw(idx = rec.pts.length - 1, arr: Point[] = rec.pts) {
    if (!mc) return; // no 2D canvas: the moments list still shows the visit
    const w = mini.width, h = mini.height, dh = docH(), fg = document.documentElement.classList.contains('light') ? '10,10,12' : '242,242,244';
    mc.clearRect(0, 0, w, h);
    secs.forEach((s, i) => {
      const y = s.offsetTop / dh * h, sh = s.offsetHeight / dh * h;
      mc.fillStyle = `rgba(${fg},${i % 2 ? .05 : .09})`; mc.fillRect(14, y + 3, w - 28, sh - 6);
      mc.fillStyle = `rgba(${fg},.55)`; mc.font = '500 19px ui-monospace,Menlo,monospace'; mc.fillText(`${String(i + 1).padStart(2, '0')} ${s.dataset.name}`, 26, y + 30);
    });
    const p = arr[idx]; if (!p) return;
    mc.strokeStyle = `rgba(${fg},.9)`; mc.lineWidth = 2; mc.strokeRect(6, p[3] * h, w - 12, innerHeight / dh * h);
    mc.beginPath();
    const from = Math.max(0, idx - 70);
    for (let i = from; i <= idx; i++) { const q = arr[i]; if (q[1] < 0) continue; const x = q[1] * w, y = q[2] * h; if (i === from) mc.moveTo(x, y); else mc.lineTo(x, y); }
    const g = mc.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#f7a9dc'); g.addColorStop(.5, '#b9a8ff'); g.addColorStop(1, '#8fd0ff');
    mc.strokeStyle = g; mc.lineWidth = 3; mc.stroke();
    if (p[1] >= 0) { mc.fillStyle = `rgb(${fg})`; mc.beginPath(); mc.arc(p[1] * w, p[2] * h, 7, 0, 7); mc.fill(); }
  }

  $('#play').addEventListener('click', () => {
    if (playing) return;
    if (rec.pts.length < 12) { toast('Move around a bit first. There’s nothing to replay yet.'); return; }
    const pts = rec.pts.slice(), t0 = pts[0][0], total = pts[pts.length - 1][0] - t0, start = performance.now(), speed = reducedMotion() ? 40 : 4;
    let i = 0; playing = true;
    renderMoments();
    (function step(now: number) {
      const tt = (now - start) * speed;
      while (i < pts.length - 1 && pts[i + 1][0] - t0 <= tt) i++;
      draw(i, pts); bar.style.width = Math.min(100, tt / total * 100) + '%';
      if (tt < total) requestAnimationFrame(step); else playing = false;
    })(start);
  });

  return { renderMoments, draw, clear() { mc?.clearRect(0, 0, mini.width, mini.height); } };
}

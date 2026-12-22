import { $, el, esc } from '../dom';
import { loadSnapshot, type Snapshot } from '../trackers/load';
import { KINDS, type Kind, type Site } from '../trackers/parse';
import { MAX_NODES, category, collects, percent, place, slots } from '../trackers/view';
import type { Ctx, Section } from './ctx';

const KIND: Record<Kind, string> = { news: 'news site', shopping: 'shopping site', social: 'social site' };

/**
 * 05 Who else has it: the companies with code on the site the visitor came from, and the visitor flowing out to each.
 * The data is the tracker snapshot from jobs/trackers. With no snapshot the section prints no company at all.
 */
export function s05({ signals: S, particles }: Ctx): Section {
  const head = $('#refHead'), lede = $('#refLede'), trk = $('#trk'), st = $('#diffStage');
  head.textContent = S.ref ? `You came from ${S.ref}.` : "We can't see where you came from.";
  lede.textContent = '';
  const pick = el('p', 'fine trkpick'), how = el('p', 'fine trkhow'), credit = el('p', 'fine trkline');
  trk.before(pick); trk.after(how, credit);
  pick.hidden = how.hidden = credit.hidden = true;

  function draw(snap: Snapshot, site: Site, kind: Kind | null) {
    const { meta } = snap, all = site.companies, shown = all.slice(0, MAX_NODES), pos = slots(shown.length);
    if (kind) {
      head.textContent = S.ref ? `You came from ${S.ref}. It's not in our tracker data, so here's a typical ${KIND[kind]}.` : `We can't see where you came from. Here's a typical ${KIND[kind]} instead.`;
    } else head.textContent = `You came from ${site.site}. Here's who has code there.`;
    const n = all.length, co = n === 1 ? 'company has' : 'companies have';
    // The visitor was on the matched site, and never on a stand-in. A company not seen on every page load got no copy every time.
    const copy = kind ? 'Each one gets its own copy of whoever reads a page it runs on.' : 'Each one that ran on the page you read got its own copy of you.';
    lede.textContent = `${n} ${co} code on ${site.site}${kind ? `, which stands in for a typical ${KIND[kind]}` : ''}. ${copy}${n > shown.length ? ` These are the ${shown.length} seen most.` : ''}`;

    let placed = false, measured = false;
    trk.innerHTML = shown.map((c) => {
      const cat = category(c, meta), where = place(c.servers[0]), sends = collects(c, meta);
      if (where) placed = true;
      if (sends.length) measured = true;
      const what = [...sends, c.share > 0 ? `Seen on ${percent(c.share)} of page loads there.` : '', where ? `Answers from ${where}.` : ''].filter(Boolean).join(' ');
      return `<li><b>${esc(c.company)}</b>${cat ? `<span class="tag">${esc(cat)}</span>` : '<span></span>'}<span>${esc(what)}</span></li>`;
    }).join('');

    st.querySelectorAll('.node').forEach((d) => d.remove());
    shown.forEach((c, i) => {
      // Category, then the server place, each on its own line and only when the snapshot has it.
      const sub = [category(c, meta), place(c.servers[0])].flatMap((t) => (t ? `<small>${esc(t)}</small>` : [])).join('');
      const d = el('div', 'node' + (pos[i].y > .3 ? ' up' : '') + (pos[i].x > .5 ? ' r' : pos[i].x < -.5 ? ' l' : ''), esc(c.company) + sub);
      d.style.setProperty('--x', String(pos[i].x)); d.style.setProperty('--y', String(pos[i].y)); st.append(d);
    });
    particles.setNodes(pos);

    // The browser itself names the referring site to the edge in the Referer header of the page load. The copy says so:
    // what this page adds is 1 file request on a match, and nothing otherwise.
    how.textContent = [
      snap.asked
        ? "Your browser named the site you came from to our server when it asked for this page. That's the Referer header, and we don't keep it. To look the site up, this page asked our server for 1 file named after it. That's the only place this page sent the name, and our log keeps no file names."
        : S.ref ? "We checked the name of the site you came from against a list, here in your browser. This page sent it nowhere. Your browser named it to our server in the Referer header when it asked for this page, and we don't keep that." : '',
      measured ? "What a company collects was measured across every site it's on, not on this one alone." : '',
      placed && meta.geoNote ? `Server places: ${meta.geoNote}` : '',
    ].filter(Boolean).join(' ');
    how.hidden = !how.textContent;
  }

  void loadSnapshot(S.ref).then((snap) => {
    if (!snap) return; // no snapshot: nothing real to show, so no company is named
    credit.textContent = snap.meta.line; credit.hidden = false;
    const foot = el('p', 'trkline'); foot.textContent = snap.meta.line; foot.style.maxWidth = '40rem';
    $('footer nav').before(foot);
    if (snap.site) return draw(snap, snap.site, null);
    const top = snap.top!, kinds = KINDS.filter((k) => top[k]);
    const show = (k: Kind) => {
      draw(snap, top[k]!, k);
      pick.querySelectorAll('button').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset.kind === k)); b.style.fontWeight = b.dataset.kind === k ? '700' : ''; });
    };
    if (kinds.length > 1) {
      pick.append('Or look at a typical ');
      kinds.forEach((k, i) => {
        const b = el('button', '', esc(KIND[k])); b.type = 'button'; b.dataset.kind = k;
        b.style.cssText = 'font:inherit;color:inherit;background:none;border:0;padding:0;text-decoration:underline;cursor:pointer';
        b.addEventListener('click', () => show(k));
        pick.append(i ? (i === kinds.length - 1 ? ' or ' : ', ') : '', b);
      });
      pick.append('.'); pick.hidden = false;
    }
    show(kinds[0]);
  });
  return {};
}

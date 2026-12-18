import { $, esc } from '../dom';
import type { Hop, Route } from './api';

type Row = [n: string, name: string, where: string];

const ms = (n: number): string => String(n >= 10 ? Math.round(n) : Math.round(n * 10) / 10);

/**
 * One row per hop the edge sent, in its order, with its own numbers. A silent router isn't in the
 * list, so the numbers can skip. A hop with no owner and no address has nothing to show and is left out.
 * Null when there's no route to draw.
 */
export function routeRows(route: Route | null | undefined): Row[] | null {
  const hops = route?.hops;
  if (!hops?.length) return null;
  const rows = hops.flatMap((h: Hop): Row[] => {
    const n = h.n != null ? String(h.n) : '';
    if (h.you) return [[n, 'You', '']];
    const name = h.owner ?? h.addrMasked;
    if (!name) return [];
    return [[n, name, h.city ?? (h.rttMs != null && h.rttMs > 0 ? `${ms(h.rttMs)} ms away` : '')]];
  });
  return rows.length ? rows : null;
}

/** 02's "The route to you" panel. It stays hidden until there's a real route. */
export function renderRoute(route: Route | null): boolean {
  const rows = routeRows(route), panel = $('#route');
  panel.hidden = !rows;
  $('#hops').innerHTML = (rows ?? []).map((r) => `<li><span>${esc(r[0])}</span><b>${esc(r[1])}</b><span>${esc(r[2])}</span></li>`).join('');
  return !!rows;
}

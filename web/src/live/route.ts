import { $, esc } from '../dom';
import type { Hop, Route } from './api';

type Row = [n: string, name: string, where: string];

/** Below 0.05 ms the rounded number would read "0 ms away", which no router is. */
const ms = (n: number): string => (n < 0.05 ? 'under 0.1' : String(n >= 10 ? Math.round(n) : Math.round(n * 10) / 10));

/**
 * One row per hop the edge sent, in its order, with its own numbers. A silent router isn't in the
 * list, so the numbers can skip. A hop with no owner and no address has nothing to show and is left out.
 * Null when there's no route to draw: no hops, or no router that answered. "You" alone is not a route.
 */
export function routeRows(route: Route | null | undefined): Row[] | null {
  const hops = route?.hops;
  if (!hops?.length) return null;
  let routers = 0;
  const rows = hops.flatMap((h: Hop): Row[] => {
    const n = h.n != null ? String(h.n) : '';
    if (h.you) return [[n, 'You', '']];
    const name = h.owner ?? h.addrMasked;
    if (!name) return [];
    routers++;
    return [[n, name, h.city ?? (h.rttMs != null && h.rttMs > 0 ? `${ms(h.rttMs)} ms away` : '')]];
  });
  return routers ? rows : null;
}

/** True when a row shows an owner or a city: names that come from the location dataset, not from the trace itself. */
export const namesPlaces = (route: Route | null | undefined): boolean => !!route?.hops?.some((h) => !h.you && (h.owner != null || h.city != null));

/** 02's "The route to you" panel. It stays hidden until there's a real route. */
export function renderRoute(route: Route | null, source?: string): boolean {
  const rows = routeRows(route), panel = $('#route'), src = $('#routeSrc');
  panel.hidden = !rows;
  // The dataset's licence asks for its name wherever its data shows.
  src.hidden = !(rows && source && namesPlaces(route));
  src.textContent = src.hidden ? '' : `Owners and cities from ${source}.`;
  $('#hops').innerHTML = (rows ?? []).map((r) => `<li><span>${esc(r[0])}</span><b>${esc(r[1])}</b><span>${esc(r[2])}</span></li>`).join('');
  return !!rows;
}

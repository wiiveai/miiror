import type { Ctx, Section } from '../sections/ctx';
import { askOneTimeName, count, fetchResolver, fetchTrace, isToken } from './api';
import { renderRoute } from './route';
import { renderStack } from './stack';

export { count } from './api';

/**
 * The DNS provider, for 03. The browser asks for the one-time name, then the page asks the edge
 * which resolver looked it up. Null when there's no token, no answer or no provider.
 */
export async function dnsProvider(readout: Ctx['readout']): Promise<string | null> {
  const token = readout?.dns?.token;
  if (!isToken(token)) return null;
  await askOneTimeName(token);
  return (await fetchResolver(token))?.provider ?? null;
}

/**
 * The calls that follow the readout: the route and the packet guess in 02, and the 5 daily totals.
 * Everything that comes back is drawn on the page and kept nowhere: no share card, no URL, no storage.
 */
export function live({ readout, signals, hud }: Ctx, sections: Record<string, Section>): void {
  count('visit');
  // The marker is the same for everyone who follows a shared link.
  if (new URLSearchParams(location.search).get('from') === 'share') count('shared');

  const s7 = sections.s7, enter7 = s7?.enter?.bind(s7);
  if (s7) s7.enter = () => { count('section07'); enter7?.(); };
  document.querySelector('#shareBtn')?.addEventListener('click', () => count('share'));
  // Counts the click on a link to wiive. It reads the link's host and nothing about where the visitor goes next.
  // A right click only opens a menu, so of the other buttons only the middle one (a new tab) counts.
  const wiive = (e: Event) => {
    if (e.type === 'auxclick' && (e as MouseEvent).button !== 1) return;
    if (e.target instanceof Element && e.target.closest<HTMLAnchorElement>('a[href]')?.hostname === 'wiive.it') count('wiive');
  };
  document.addEventListener('click', wiive);
  document.addEventListener('auxclick', wiive);

  // With no edge there's nothing more to ask for.
  if (!readout) return;
  if (renderStack(readout.tcp, signals.os)) hud.read('network stack');
  fetchTrace().then((route) => { if (renderRoute(route, readout.geo?.source)) hud.read('route'); });
}

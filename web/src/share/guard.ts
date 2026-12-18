import type { Stat } from './card';

/**
 * The last check before anything is drawn on the share card.
 * A stat gets on the card only when its value is a bare count or a count of seconds, and its label is one of these.
 * So a place, an employer, a device ID, typed text or a setting can't ride along, whatever the caller passes.
 */
export const CARD_LABELS: readonly string[] = ['signals read about me', 'cookies used', 'to find my street'];
const VALUE = /^\d{1,5}( s)?$/;

export function safeStats(stats: readonly Stat[]): Stat[] {
  return stats.filter((s) => typeof s[0] === 'string' && VALUE.test(s[0]) && CARD_LABELS.includes(s[1])).slice(0, CARD_LABELS.length);
}

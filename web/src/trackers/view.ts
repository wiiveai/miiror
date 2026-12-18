// Turns snapshot rows into the words section 05 prints. Every word comes from the snapshot or is a plain count.
import type { Company, Meta, Place } from './parse';

/** The scene holds 8 companies at most. */
export const MAX_NODES = 8;

/** Where each company sits around the visitor, in stage units. The prototype's 8 places. */
const SLOTS: readonly (readonly [number, number])[] = [
  [-.92, .62], [-.2, .98], [.72, .78], [1.04, .08], [.78, -.7], [.02, -1], [-.82, -.72], [-1.1, -.06],
];

/** n places out of the 8, spread around the ring. */
export function slots(n: number): { x: number; y: number }[] {
  const k = Math.min(Math.max(n, 0), MAX_NODES);
  return Array.from({ length: k }, (_, i) => { const [x, y] = SLOTS[Math.floor(i * SLOTS.length / k)]; return { x, y }; });
}

export const place = (p: Place | undefined): string | null => (p ? [p.city, p.city ? p.region ?? p.countryName : p.countryName].filter(Boolean).join(', ') || null : null);

/** A label the snapshot itself holds. A key such as "constructor" finds nothing, not something every object has. */
const own = (map: Record<string, string>, key: string): string | undefined => (Object.hasOwn(map, key) ? map[key] : undefined);

/** The first category the snapshot has a label for. */
export const category = (c: Company, meta: Meta): string | null => c.categories.map((k) => own(meta.categories, k)).find(Boolean) ?? null;

/** What the company collects, in the snapshot's own sentences. Empty when the dataset measured nothing. */
export const collects = (c: Company, meta: Meta): string[] => c.collects.flatMap((k) => own(meta.signals, k) ?? []);

export const percent = (share: number): string => (share > 0 && share < .01 ? 'under 1%' : `${Math.round(share * 100)}%`);

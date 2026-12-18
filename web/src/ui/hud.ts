import { $ } from '../dom';

export interface Hud {
  /** Counts each named signal once, however many sections show it. */
  read(...keys: string[]): void;
  count(): number;
  onChange(cb: () => void): void;
}

/** "N signals read", in the header and in section 01. */
export function createHud(): Hud {
  const hudN = $('#hudN'), chipN = $('#chipN'), seen = new Set<string>(), subs: (() => void)[] = [];
  return {
    read(...keys) {
      const before = seen.size;
      keys.forEach((k) => seen.add(k));
      if (seen.size === before) return;
      hudN.textContent = chipN.textContent = String(seen.size);
      subs.forEach((cb) => cb());
    },
    count: () => seen.size,
    onChange(cb) { subs.push(cb); },
  };
}

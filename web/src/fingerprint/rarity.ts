/**
 * How rare this browser looks, from a public dataset. It's an estimate, and the page says so, until the
 * opt-in count (`rarity` in the contract) has real numbers to show instead.
 *
 * Dataset: AmIUnique, 118,934 browser fingerprints collected from November 2014. Published as
 * "Beauty and the Beast: Diverting Modern Web Browsers to Build Unique Browser Fingerprints",
 * IEEE Symposium on Security and Privacy, 2016. `bits` is the entropy the paper's table gives for
 * the attribute, averaged over every browser in the study. It is not looked up from this visitor's
 * own value, and the page says so. Signals the paper didn't measure add nothing.
 */
export const DATASET = { name: 'AmIUnique', year: 2016, browsers: 118934 };

export const BITS = {
  os: { bits: 2.310, attribute: 'Platform', label: 'operating system' },
  gpu: { bits: 3.406, attribute: 'WebGL renderer', label: 'graphics chip' },
  fonts: { bits: 8.379, attribute: 'List of fonts', label: 'fonts' },
  canvas: { bits: 8.278, attribute: 'Canvas', label: 'drawing signature' },
} as const;
export type RarityKey = keyof typeof BITS;

export interface Rarity {
  /** "1 in `oneIn`", rounded to 2 figures. */
  oneIn: number;
  /** True when the sum hit the size of the dataset, which is as rare as it can say. */
  capped: boolean;
  /** The signals that counted, as the page names them. */
  used: string[];
}

const round2 = (n: number): number => { const p = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 1); return Math.round(n / p) * p; };

/**
 * Adds the bits of every signal that was read cleanly and stops at the dataset's size: 118,934 browsers
 * can't show anything rarer than 1 in 118,934. Signals overlap, so adding overcounts. That's why it's an estimate.
 */
export function estimateRarity(have: readonly RarityKey[]): Rarity | null {
  const keys = (Object.keys(BITS) as RarityKey[]).filter((k) => have.includes(k));
  if (!keys.length) return null;
  const sum = keys.reduce((s, k) => s + BITS[k].bits, 0), max = Math.log2(DATASET.browsers);
  const capped = sum >= max;
  return { oneIn: capped ? DATASET.browsers : round2(2 ** sum), capped, used: keys.map((k) => BITS[k].label) };
}

import { MACHINES, type Machine } from './machines';

/**
 * The one speed-test time measured for real, used to turn milliseconds into a score:
 * the machine this was built on, an Intel Xeon (Sapphire Rapids, 2.1 GHz) in headless Chromium,
 * median of 7 runs of signals/bench.ts. Its score is the weak link. Replace both numbers with a
 * measurement from any laptop in machines.ts.
 */
export const ANCHOR = { ms: 35.5, score: 1600 };

/** Speed-test time to single-core score. A chip that's 2 times as fast takes half as long. */
export const scoreFromMs = (benchMs: number): number => (ANCHOR.ms * ANCHOR.score) / benchMs;

/** Least squares over the table: year = a + b * ln(score). */
export function fit(machines: readonly Machine[] = MACHINES): { a: number; b: number } {
  const xs = machines.map((m) => Math.log(m.score)), ys = machines.map((m) => m.year), n = machines.length;
  const mx = xs.reduce((s, x) => s + x, 0) / n, my = ys.reduce((s, y) => s + y, 0) / n;
  const b = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0);
  return { a: my - b * mx, b };
}
const FIT = fit();

/** The year a laptop with this score most likely shipped, by the fitted line. */
export const yearFromScore = (score: number): number => FIT.a + FIT.b * Math.log(score);

export interface AgeGuess {
  /** Whole years, 1 to 10. Always shown as "about" and tagged "A GUESS". */
  years: number;
  /** 'chip': the graphics chip names a model in the table. 'speed': from the speed test and the fitted line. */
  from: 'chip' | 'speed';
  /** The year the guess points at. */
  year: number;
}

/**
 * How old the machine is. A named chip beats the speed test: it dates when the model first shipped,
 * and the speed test moves with whatever else the machine is doing. Either way it's a guess.
 */
export function guessAge(gpu: string | null, benchMs: number, thisYear: number): AgeGuess | null {
  const named = gpu ? MACHINES.filter((m) => m.gpu?.test(gpu)) : [];
  const from = named.length ? 'chip' : 'speed';
  if (!named.length && !(benchMs > 0)) return null;
  const year = Math.round(named.length ? named.reduce((s, m) => s + m.year, 0) / named.length : yearFromScore(scoreFromMs(benchMs)));
  return { years: Math.max(1, Math.min(10, thisYear - year)), from, year };
}

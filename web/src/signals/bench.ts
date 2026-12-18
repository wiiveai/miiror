/** A short burst of arithmetic. How long it takes says roughly how fast the processor is. */
export function runBench(now: () => number = () => performance.now()): number {
  const t = now();
  let a = 0;
  for (let i = 0; i < 3e6; i++) a += Math.sqrt(i ^ (a & 7));
  return now() - t;
}

/** Slower chip, older machine. The page labels this "a guess". */
export const ageGuess = (benchMs: number): number => Math.max(1, Math.min(9, Math.round(benchMs / 5)));

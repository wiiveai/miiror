import { $, reducedMotion } from '../dom';
import type { Hud } from '../ui/hud';
import { boundKm, narrow, type Disc, type Narrowed } from './narrow';
import { timeRegions, type Timing } from './probe';

const n0 = (n: number): string => Math.round(n).toLocaleString('en-US');
const took = (t: Timing): string => (t.ms > 0 ? `${ms(t.ms)} ms` : `under ${ms(t.atMostMs)} ms`);
const ms = (n: number): string => String(n >= 10 ? Math.round(n) : Math.max(.1, Math.round(n * 10) / 10));

/** The 3 lines of step 2. `had` is the radius the page already had, or null. Null when no region answered: the step then shows nothing. */
export function regionCopy(timings: Timing[], result: Narrowed, had: number | null): { msg: string; pings: string[]; out: string } | null {
  if (!timings.length) return null;
  const slowFirst = [...timings].sort((a, b) => b.ms - a.ms), nearest = slowFirst[slowFirst.length - 1];
  const count = timings.length === 1 ? '1 server in 1 region' : `${timings.length} servers in different regions`;
  let out = '';
  if (result.kind === 'narrowed' && (had == null || result.km < had)) out = `Where they overlap is a circle about ${n0(result.km * 2)} km wide.`;
  else if (result.kind === 'conflict') out = "The timings don't fit that circle. No signal is fast enough to reach these servers from inside it.";
  else if (result.kind !== 'none') out = `The closest, ${nearest.region.name}, answered in ${took(nearest)}. That only says you're within ${n0(boundKm(nearest.atMostMs))} km of it, ${had == null ? 'which rules nothing out' : 'so the circle stays'}.`;
  return {
    msg: `Your browser just timed ${count}. The fast ones rule places out.`,
    // 0 on the clock means the round trip was shorter than the clock's step, not that it took no time.
    pings: slowFirst.map((t) => `${t.region.name} ${took(t)}`),
    out,
  };
}

export interface RegionStep {
  /** The network circle from the readout, or null. */
  network: Disc | null;
  /** The radius the page shows right now, in km, or null when there's no circle yet. */
  best(): number | null;
  /** Shrinks the circle on the page. */
  narrowTo(km: number): void;
  hud: Hud;
}

/**
 * Step 2 of section 02, the part the browser measures. Runs when the section is entered.
 * With reduced motion the list and the circle appear once, in their end state.
 */
export async function regionStep({ network, best, narrowTo, hud }: RegionStep, probe = () => timeRegions(location.hostname)): Promise<void> {
  const timings = await probe();
  const result = narrow(network, timings.map((t) => ({ lat: t.region.lat, lon: t.region.lon, ms: t.atMostMs })));
  const copy = regionCopy(timings, result, best());
  if (!copy) return;
  const step = $('#stepTime'), box = $('#regionPings');
  step.hidden = false; step.classList.add('on');
  $('#regionMsg').textContent = copy.msg;
  hud.read('region timing');
  const finish = () => {
    box.textContent = copy.pings.join(' · ');
    $('#regionOut').textContent = copy.out;
    const had = best();
    if (result.kind === 'narrowed' && (had == null || result.km < had)) narrowTo(result.km);
  };
  if (reducedMotion()) return finish();
  copy.pings.forEach((_, i) => setTimeout(() => {
    if (i === copy.pings.length - 1) finish(); else box.textContent = copy.pings.slice(0, i + 1).join(' · ');
  }, i * 230));
}

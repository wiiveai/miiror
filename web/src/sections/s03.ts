import { $, el } from '../dom';
import { fingerprint, onFingerprintChange, type Fingerprint } from '../fingerprint';
import { reveals, type Say } from '../fingerprint/reveals';
import { readBattery, type Battery } from '../signals/battery';
import { dnsProvider } from '../live';
import type { Ctx, Section } from './ctx';

/** Which signal each line counts as. The incognito fallback isn't one, and the installed apps are read off the fonts. */
const counted = (says: Say[]): string[] =>
  says.map((s) => (s[0] === 'installed apps' ? 'fonts' : s[0])).filter((k) => k !== 'incognito');

/** 03 Reveals: what the signals add up to, one line each. The rules are in fingerprint/reveals.ts. */
export function buildSays({ signals, readout }: Pick<Ctx, 'signals' | 'readout'>, dns?: string | null, fp: Fingerprint = fingerprint()): Say[] {
  return reveals(signals, readout, fp, dns);
}

export function s03(ctx: Ctx): Section {
  const ul = $('#says');
  const io = new IntersectionObserver((es) => es.forEach((e) => e.target.classList.toggle('on', e.isIntersecting)), { rootMargin: '-34% 0px -34% 0px' });
  let says: Say[] = [], entered = false, dns: string | null = null;
  const render = () => {
    says = buildSays(ctx, dns);
    io.disconnect(); ul.innerHTML = '';
    says.forEach((s) => { const li = el('li', 'say', `<q>${s[1]}</q><span class="tag">${s[3]}</span><small>${s[2]}</small>`); ul.append(li); io.observe(li); });
    if (entered) ctx.hud.read(...counted(says));
  };
  render();
  dnsProvider(ctx.readout).then((p) => { if (p) { dns = p; render(); } });
  readBattery(navigator as { getBattery?: () => Promise<Battery> }).then((b) => { if (b) { ctx.signals.battery = b; render(); } });
  onFingerprintChange(render);
  return { enter() { entered = true; ctx.hud.read(...counted(says)); } };
}

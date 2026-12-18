import { $, el, esc } from '../dom';
import { readBattery, type Battery } from '../signals/battery';
import { hasAdobe, hasOffice } from '../signals/fonts';
import { dnsProvider } from '../live';
import { baseLanguages } from '../signals/languages';
import { employer, type Ctx, type Section } from './ctx';

type Say = [key: string, quote: string, how: string, tag: string];

/** Which signal each line counts as. Incognito isn't one, and the installed apps are read off the fonts. */
const counted = (says: Say[]): string[] =>
  says.map((s) => (s[0] === 'installed apps' ? 'fonts' : s[0])).filter((k) => k !== 'incognito');

/** 03 Reveals: what the signals add up to, one line each. `quote` and `how` are HTML, so every value in them is escaped. */
export function buildSays({ signals: S, readout }: Pick<Ctx, 'signals' | 'readout'>, dns?: string | null): Say[] {
  const apps = [hasOffice(S.fonts) && 'Office', hasAdobe(S.fonts) && 'Adobe apps'].filter(Boolean);
  const org = employer(readout), langs = baseLanguages(S.langs), src = readout?.geo?.source;
  return ([
    org && ['network owner', `You're on ${esc(org)}'s network.`, 'We look up who owns your network address. It only shows when the owner is a company or a university.', 'NO PROMPT'],
    dns && ['DNS provider', `${esc(dns)} sees every site you visit.`, `Your DNS provider. We hand your browser a one-time address and watch which resolver comes asking for it.${src ? ` We name its network from ${esc(src)}.` : ''}`, 'NO PROMPT'],
    ['incognito', "Incognito wouldn't have hidden any of this.", 'Private windows clear cookies when you close them. Almost everything on this page comes from somewhere else.', 'NO PROMPT'],
    apps.length && ['installed apps', `You have ${apps.join(' and ')} installed.`, `Those apps bring their own fonts. We measured how wide a line of text renders, and ${S.fonts.length} fonts answered.`, 'NO PROMPT'],
    S.battery && ['battery', `Battery ${Math.round(S.battery.level * 100)}%. ${S.battery.charging ? 'Charging.' : 'On battery.'}`, 'Chrome hands this to any page that asks.', 'CHROME ONLY'],
    S.gpu && ['graphics chip', `Your graphics chip is ${esc(S.gpu)}.`, 'The 3D engine in your browser names its hardware out loud.', 'NO PROMPT'],
    ['speed test', `This ${S.touch ? 'device' : 'laptop'} is about ${S.age} year${S.age > 1 ? 's' : ''} old.`, `We ran a ${Math.round(S.benchMs)} ms speed test on your processor while you read the headline.`, 'A GUESS'],
    langs.length && ['languages', `You read ${esc(langs.join(', then '))}.`, 'Your browser sends its language list with every request, in order.', 'NO PROMPT'],
    ['screen', `Your screen is ${esc(S.screen)}.`, 'Screen size, pixel density and colour range narrow down the exact model.', 'NO PROMPT'],
    S.gpc !== undefined && ['privacy control', S.gpc ? 'You asked not to be sold. Most sites ignore it.' : "You haven't told sites to stop selling your data.", 'Global Privacy Control is a browser setting. Yours is ' + (S.gpc ? 'on.' : 'off.'), 'NO PROMPT'],
  ] as (Say | false | 0 | '' | null | undefined)[]).filter((s): s is Say => !!s).slice(0, 6);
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
  return { enter() { entered = true; ctx.hud.read(...counted(says)); } };
}

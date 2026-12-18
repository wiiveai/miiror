import { esc } from '../dom';
import type { Readout } from '../readout/types.gen';
import type { Signals } from '../signals';
import { employer } from '../sections/ctx';
import { baseLanguages } from '../signals/languages';
import { MACHINES } from './machines';
import { gb } from './incognito';
import { EMPTY, type Fingerprint } from './index';

export type Say = [key: string, quote: string, how: string, tag: string];
type Maybe = Say | false | 0 | '' | null | undefined;

/** The 6 reveals, in order. One that fails its rule is left out, except incognito, which falls back, and the age, which always shows as a guess. */
function core(S: Signals, readout: Readout | null, fp: Fingerprint, dns?: string | null): Maybe[] {
  const org = employer(readout), src = readout?.geo?.source;
  const years = fp.age?.years ?? S.age;
  const ageHow = fp.age?.from === 'chip'
    ? `Your graphics chip gives its name as ${esc(S.gpu)}. Laptops with that chip first shipped in ${fp.age.year}. Yours could be newer.`
    : `We ran a ${Math.round(S.benchMs)} ms speed test on your processor while you read the headline, and set it against ${MACHINES.length} laptops we know the age of.`;
  return [
    org && ['network owner', `You're on ${esc(org)}'s network.`, 'We look up who owns your network address. It only shows when the owner is a company or a university.', 'NO PROMPT'],
    dns && ['DNS provider', `${esc(dns)} sees every site you visit.`, `Your DNS provider. We hand your browser a one-time address and watch which resolver comes asking for it.${src ? ` We name its network from ${esc(src)}.` : ''}`, 'NO PROMPT'],
    fp.incognito
      ? ['private window', "You're in a private window. It didn't hide any of this.", `A private window gets a small storage allowance, and your browser tells any page the number. Yours is ${gb(fp.incognito.quota)}. A small disk gives a low number in a normal window too, so this is a guess.`, 'A GUESS']
      : ['incognito', "Incognito wouldn't have hidden any of this.", 'Private windows clear cookies when you close them. Almost everything on this page comes from somewhere else.', 'NO PROMPT'],
    fp.apps.length && ['installed apps', `You have ${fp.apps.join(' and ')} installed.`, 'Those apps bring their own fonts. We measured how wide a line of text renders, and several of their fonts answered. Fonts can be installed without the app, but rarely that many.', 'NO PROMPT'],
    fp.chromium && S.battery && ['battery', `Battery ${Math.round(S.battery.level * 100)}%. ${S.battery.charging ? 'Charging.' : 'On battery.'}`, 'Chrome hands this to any page that asks.', 'CHROME ONLY'],
    ['speed test', `This ${S.touch ? 'device' : 'laptop'} is about ${years} year${years > 1 ? 's' : ''} old.`, ageHow, 'A GUESS'],
  ];
}

/** The backup pool. It fills the row, in this order, when fewer than 6 of the reveals above qualify. */
function backups(S: Signals, fp: Fingerprint): Maybe[] {
  const langs = baseLanguages(S.langs);
  return [
    langs.length && ['languages', `You read ${esc(langs.join(', then '))}.`, 'Your browser sends its language list with every request, in order.', 'NO PROMPT'],
    fp.keyboard && ['keyboard', `You type on ${fp.keyboard === 'AZERTY' ? 'an' : 'a'} ${esc(fp.keyboard)} keyboard.`, 'Chrome tells a page which letter each key types. That gives away the layout, and often the country.', 'CHROME ONLY'],
    ['screen', `Your screen is ${esc(S.screen)}${S.hdr ? ', with HDR' : ''}.`, 'Screen size, pixel density and colour range narrow down the exact model.', 'NO PROMPT'],
    fp.adBlock && ['ad blocker', 'You block ads.', "We put an empty box on the page and named it like an ad. Your blocker hid it. We didn't load an ad to find out.", 'NO PROMPT'],
    S.gpc !== undefined && ['privacy control', S.gpc ? 'You asked not to be sold. Most sites ignore it.' : "You haven't told sites to stop selling your data.", 'Global Privacy Control is a browser setting. Yours is ' + (S.gpc ? 'on.' : 'off.'), 'NO PROMPT'],
  ];
}

/** 03 Reveals: 6 lines at most. `quote` and `how` are HTML, so every value in them is escaped. */
export function reveals(S: Signals, readout: Readout | null, fp: Fingerprint = EMPTY, dns?: string | null): Say[] {
  return [...core(S, readout, fp, dns), ...backups(S, fp)].filter((s): s is Say => !!s).slice(0, 6);
}

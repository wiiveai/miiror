import { $, esc } from '../dom';
import { employer, type Ctx, type Section } from './ctx';

type Row = [key: string, value: string];

/** 07 The turn: what an agent hands over today, next to what a wiive hands over. */
export function s07({ signals: S, readout }: Ctx): Section {
  const org = employer(readout);
  const theirs = ([
    ['device ID', S.id], ['near', S.city], org && ['network owner', org], ['machine', S.gpu || S.os], S.langs[0] && ['languages', S.langs[0]],
    ['typing rhythm', 'on file'], ['hesitations', 'on file'], ['inbox', 'every message'], ['calendar', 'every event'],
    ['cards', 'every saved card'], ['contacts', 'everyone you know'],
  ] as (Row | false | '' | null | undefined)[]).filter((r): r is Row => !!r);
  $('#theirs').innerHTML = theirs.map((r) => `<li><span>${esc(r[0])}</span><span>${esc(r[1])}</span></li>`).join('');
  return {};
}

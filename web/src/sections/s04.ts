import { $, esc } from '../dom';
import { watchVoices } from '../signals/voices';
import type { Ctx, Section } from './ctx';

type Row = [key: string, value: string];

/** Rows that show a signal section 01 already counted under another name. */
const SAME: Record<string, string> = { 'fonts found': 'fonts', 'processor and memory': 'processor' };
const counted = (rows: Row[]): string[] => rows.map((r) => SAME[r[0]] ?? r[0]);

/** 04 Fingerprint: the device ID and what it's built from. */
export function s04({ signals: S, readout, hud }: Ctx): Section {
  let rows: Row[] = [], entered = false;
  const render = () => {
    const ja4 = readout?.tls?.ja4;
    rows = ([
      ja4 && ['handshake signature', ja4],
      ['graphics chip', S.gpu || 'masked by your browser'],
      ['fonts found', `${S.fonts.length} of 30`],
      ['drawing signature', S.canvas || 'blocked'],
      S.voices > 0 && ['voices installed', String(S.voices)],
      S.cores && ['processor and memory', `${S.cores} cores` + (S.mem ? `, ${S.mem} GB class` : '')],
      ['screen', S.screen],
      ['time zone', S.tz],
    ] as (Row | false | 0 | '' | null | undefined)[]).filter((r): r is Row => !!r);
    $('#devid').textContent = S.id;
    $('#kv').innerHTML = rows.map((r) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join('');
    $('#same').innerHTML = ['Normal window', 'Private window', 'After clearing cookies'].map((n) => `<li><span>${n}</span><b>${esc(S.id)}</b></li>`).join('');
    if (entered) hud.read(...counted(rows));
  };
  render();
  watchVoices(window.speechSynthesis, (n) => { S.voices = n; render(); });
  return { enter() { entered = true; hud.read(...counted(rows)); } };
}

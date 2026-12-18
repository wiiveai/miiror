import { $, el, esc, reducedMotion } from '../dom';
import type { Readout } from '../readout/types.gen';
import type { Ctx, Section } from './ctx';

/** What the TLS handshake says about the browser, set against what the browser claims to be. */
export function handshakeLine(tls: Readout['tls']): string | null {
  if (!tls?.claimed || tls.match === undefined) return null;
  if (tls.match) return `says ${tls.claimed}, and the handshake agrees`;
  return tls.real ? `says ${tls.claimed}, but the handshake looks like ${tls.real}` : null;
}

type Row = [key: string, value: string, at: number];

/** 01 Here's you: the log of everything read before the visitor typed. */
export function s01({ signals: S, readout, readoutAt, hud, particles }: Ctx): Section {
  const handshake = handshakeLine(readout?.tls);
  const rows = ([
    readout?.ip?.masked && ['network address', readout.ip.masked, readoutAt],
    readout?.network?.owner && ['network owner', readout.network.owner, readoutAt],
    handshake && ['handshake', handshake, readoutAt],
    ['time zone', `${S.tz}, so you're probably near ${S.city}`, S.at.tz],
    S.langs.length && ['languages', S.langs.join(', '), S.at.langs],
    ['system', `${S.os}, ${S.browser}`, S.at.browser],
    ['screen', S.screen + (S.p3 ? ', wide colour' : '') + (S.hdr ? ', HDR' : ''), S.at.color],
    S.gpu && ['graphics chip', S.gpu, S.at.gpu],
    S.cores && ['processor', `${S.cores} cores` + (S.mem ? `, ${S.mem} GB class` : ''), S.at.hardware],
    ['input', S.touch ? 'touch screen' : 'mouse or trackpad', S.at.touch],
    ['fonts', `${S.fonts.length} of 30 we checked for`, S.at.fonts],
    ['came from', S.ref || 'a typed link or a bookmark', S.at.ref],
    ['device ID', S.id, S.at.id],
  ] as (Row | false | 0 | '' | null | undefined)[]).filter((r): r is Row => !!r);

  return {
    enter() {
      const log = $('#log'), RM = reducedMotion();
      rows.forEach((r, i) => setTimeout(() => {
        const last = i === rows.length - 1;
        log.append(el('div', 'row' + (last ? ' id' : ''), `<span class="t">+${String(Math.round(r[2])).padStart(4, '0')} ms</span><span class="k">${esc(r[0])}</span><span class="v">${esc(r[1])}</span>`));
        hud.read(r[0]); particles.setReveal((i + 1) / rows.length);
        if (last) particles.puff(8);
      }, RM ? 0 : 180 + i * 260));
    },
  };
}

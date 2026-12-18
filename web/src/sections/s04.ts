import { $, esc } from '../dom';
import { fingerprint } from '../fingerprint';
import '../fingerprint/fingerprint.css';
import { countedRows, printRows, renderExtras, sameRows } from '../fingerprint/print';
import type { Ctx, Section } from './ctx';

/** 04 Fingerprint: the device ID and each thing it's hashed from. The reads are in src/fingerprint. */
export function s04({ signals: S, hud }: Ctx): Section {
  const rows = printRows(fingerprint());
  $('#devid').textContent = S.id;
  $('#kv').innerHTML = rows.map((r) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join('');
  $('#same').innerHTML = sameRows(fingerprint()).map((n) => `<li><span>${n}</span><b>${esc(S.id)}</b></li>`).join('');
  renderExtras($('#same'), fingerprint());
  return { enter() { hud.read(...countedRows(rows)); } };
}

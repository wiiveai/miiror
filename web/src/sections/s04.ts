import { $, esc } from '../dom';
import { fingerprint } from '../fingerprint';
import '../fingerprint/fingerprint.css';
import { checkLine, countedRows, printRows, renderExtras, sameRows } from '../fingerprint/print';
import { renderOptIn } from '../rarity/optin';
import type { Ctx, Section } from './ctx';

/** 04 Fingerprint: the device ID and each thing it's hashed from. The reads are in src/fingerprint. */
export function s04({ signals: S, readout, hud }: Ctx): Section {
  const rows = printRows(fingerprint());
  $('#devid').textContent = S.id;
  $('#kv').innerHTML = rows.map((r) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join('');
  $('#same').innerHTML = sameRows(fingerprint()).map((n) => `<li><span>${n}</span><b>${esc(S.id)}</b></li>`).join('');
  renderExtras($('#same'), fingerprint());
  $('#checkUs').textContent = checkLine(fingerprint());
  // The opt-in gets the ID and the public salt, and nothing else from the fingerprint.
  renderOptIn([...$('#s4 .copy').querySelectorAll('.fp-x')].at(-1) ?? $('#same'), readout?.rarity, S.id);
  return { enter() { hud.read(...countedRows(rows)); } };
}

import { $, esc } from '../dom';
import { fingerprint } from '../fingerprint';
import '../fingerprint/fingerprint.css';
import { printRows, renderExtras, type Row } from '../fingerprint/print';
import type { Ctx, Section } from './ctx';

/** Rows that show a signal section 01 already counted under another name. */
const SAME: Record<string, string> = { 'fonts found': 'fonts', 'processor and memory': 'processor' };
const counted = (rows: Row[]): string[] => rows.map((r) => SAME[r[0]] ?? r[0]);

/** 04 Fingerprint: the device ID and each thing it's hashed from. The reads are in src/fingerprint. */
export function s04({ signals: S, hud }: Ctx): Section {
  const rows = printRows(fingerprint());
  $('#devid').textContent = S.id;
  $('#kv').innerHTML = rows.map((r) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td></tr>`).join('');
  $('#same').innerHTML = ['Normal window', 'Private window', 'After clearing cookies'].map((n) => `<li><span>${n}</span><b>${esc(S.id)}</b></li>`).join('');
  renderExtras($('#same'), fingerprint());
  return { enter() { hud.read(...counted(rows)); } };
}

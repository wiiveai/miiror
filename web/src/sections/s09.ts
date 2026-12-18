import { $ } from '../dom';
import { wireShare } from '../share/actions';
import { renderCard } from '../share/card';
import type { Ctx, Section } from './ctx';

/** 09 Share: the card, redrawn whenever the count of signals changes. */
export function s09({ signals: S, hud, toast }: Ctx): Section {
  const card = $<HTMLCanvasElement>('#card');
  const shown = wireShare(card, toast);
  const nums = $('#cardNums');
  // The line beside the card counts what the card carries, so it stays true once the seconds are on it.
  const draw = () => { nums.textContent = String(renderCard(card, { signalsRead: hud.count(), geoSecs: S.geoSecs }).length); shown(); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  hud.onChange(() => { clearTimeout(timer); timer = setTimeout(draw, 250); });
  const fonts = document.fonts;
  Promise.all([fonts.load('800 50px "Pearl Agrandir"'), fonts.load('700 92px "Pearl Apercu"')]).catch(() => {}).then(draw);
  return { enter: draw };
}

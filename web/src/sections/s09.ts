import { $ } from '../dom';
import { wireShare } from '../share/actions';
import { cardStats, drawCard } from '../share/card';
import type { Ctx, Section } from './ctx';

/** 09 Share: the card, redrawn whenever the count of signals changes. */
export function s09({ signals: S, hud, toast }: Ctx): Section {
  const card = $<HTMLCanvasElement>('#card');
  const draw = () => drawCard(card, cardStats(hud.count(), S.geoSecs));
  let timer: ReturnType<typeof setTimeout> | undefined;
  hud.onChange(() => { clearTimeout(timer); timer = setTimeout(draw, 250); });
  wireShare(card, toast);
  const fonts = document.fonts;
  Promise.all([fonts.load('800 50px "Pearl Agrandir"'), fonts.load('700 92px "Pearl Apercu"')]).catch(() => {}).then(draw);
  return { enter: draw };
}

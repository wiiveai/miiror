import { createPlayer } from '../replay/player';
import { createTyping } from '../replay/typing';
import type { Ctx, Section } from './ctx';

/** 06 Replay: the visit played back, and the typing rhythm box. Both live in this tab's memory only. */
export function s06({ recorder, secs, dwell, toast, hud }: Ctx): Section & { onMark(): void } {
  const player = createPlayer(recorder, secs, dwell, toast), typing = createTyping();
  return {
    enter() { hud.read('pointer path', 'scrolling', 'hesitations', 'tab switches', 'copy length'); player.renderMoments(); player.draw(); },
    onMark: player.renderMoments,
    wipe() { typing.wipe(); player.renderMoments(); player.clear(); },
  };
}

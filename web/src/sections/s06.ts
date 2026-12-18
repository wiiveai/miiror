import { createPlayer } from '../replay/player';
import { rr } from '../replay/rr';
import { createTyping } from '../replay/typing';
import type { Ctx, Section } from './ctx';

/** 06 Replay: the rrweb recording played back, and the typing rhythm box. Both live in this tab's memory only. */
export function s06({ secs, dwell, toast, hud }: Ctx): Section & { onMark(): void } {
  const player = createPlayer(secs, dwell, toast), typing = createTyping();
  return {
    enter() { hud.read('pointer path', 'scrolling', 'hesitations', 'tab switches', 'copy length'); player.renderMoments(); },
    onMark: player.renderMoments,
    wipe() { typing.wipe(); player.clear(); rr()?.wipe(); player.renderMoments(); },
  };
}

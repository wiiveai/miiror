import { $ } from '../dom';

interface Watched {
  /** Milliseconds since the pointer last moved, or since the page last scrolled on a touch screen. */
  idleMs(): number;
  pointer(): { x: number; y: number };
  /** Tells the recorder a pause has started, so the next move logs it. */
  pause(): void;
}

/**
 * The label that counts how long you've hesitated. With a mouse it follows the still cursor.
 * On a touch screen there's no cursor to hover, so it sits at the bottom and counts the pause in your scrolling.
 */
export function createHesitation(watched: Watched): { hide(): void } {
  const hes = $('#hes'), fine = matchMedia('(pointer:fine)'), touch = matchMedia('(pointer:coarse)');
  setInterval(() => {
    const idle = watched.idleMs(), { x, y } = watched.pointer(), still = idle > 2500 && !document.hidden;
    if (still && x > 0 && fine.matches) {
      watched.pause();
      hes.textContent = `hesitated ${(idle / 1000).toFixed(1)} s`;
      hes.style.transform = `translate(${Math.min(x + 16, innerWidth - 130)}px,${y + 18}px)`;
      hes.classList.add('on');
    } else if (still && touch.matches && !fine.matches && scrollY > 0) {
      watched.pause();
      hes.textContent = `paused ${(idle / 1000).toFixed(1)} s`;
      hes.style.transform = '';
      hes.classList.add('on', 'pausebar');
    }
  }, 100);
  return { hide() { hes.classList.remove('on', 'pausebar'); } };
}

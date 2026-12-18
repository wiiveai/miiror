import { $ } from '../dom';

interface Watched {
  /** Milliseconds since the pointer last moved. */
  idleMs(): number;
  pointer(): { x: number; y: number };
  /** Tells the recorder a pause has started, so the next move logs it. */
  pause(): void;
}

/** The label that follows a still cursor and counts how long it has hesitated. */
export function createHesitation(watched: Watched): { hide(): void } {
  const hes = $('#hes'), fine = matchMedia('(pointer:fine)');
  setInterval(() => {
    const idle = watched.idleMs(), { x, y } = watched.pointer();
    if (idle > 2500 && x > 0 && !document.hidden && fine.matches) {
      watched.pause();
      hes.textContent = `hesitated ${(idle / 1000).toFixed(1)} s`;
      hes.style.transform = `translate(${Math.min(x + 16, innerWidth - 130)}px,${y + 18}px)`;
      hes.classList.add('on');
    }
  }, 100);
  return { hide() { hes.classList.remove('on'); } };
}

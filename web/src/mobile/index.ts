import './mobile.css';
import { $$, el, reducedMotion } from '../dom';
import type { Particles } from '../particles';
import { asked } from '../ui/asked';
import type { Toast } from '../ui/toast';
import { createTiltReader, permission } from './tilt';

/**
 * The phone's tilt button. Reading motion needs a press and the browser's own prompt (guardrail 4), so it's offered only where there is one.
 * Once allowed, tilting moves the particle figure. The readings drive the scene and nothing else.
 */
export function tiltButton({ particles, toast }: { particles: Particles; toast: Toast }): void {
  const ask = permission();
  if (!ask || reducedMotion() || !matchMedia('(pointer:coarse)').matches) return;
  const buttons = $$('#s1 .stage, #s4 .stage, #s7 .stage').map((stage) => {
    const b = el('button', 'tiltbtn', 'Tilt to move your reflection');
    b.type = 'button'; stage.append(b);
    return b;
  });
  const reader = createTiltReader();
  const onTilt = (e: DeviceOrientationEvent) => {
    if (e.beta === null || e.gamma === null) return;
    const t = reader.read(e.beta, e.gamma, screen.orientation?.angle ?? 0);
    particles.setTilt(t.x, t.y);
  };
  const press = async () => {
    let answer: 'granted' | 'denied' = 'denied';
    asked();
    try { answer = await ask(); } catch { /* the prompt was dismissed */ }
    if (answer !== 'granted') return toast('Your phone said no, so nothing moves.');
    addEventListener('deviceorientation', onTilt);
    buttons.forEach((b) => b.remove());
    toast("Tilt your phone. It's read here in this tab and goes nowhere.");
  };
  buttons.forEach((b) => b.addEventListener('click', press));
}

/** `?fps` shows the frame rate and the particle count on the page itself, to measure a real phone. Nothing is sent or kept. */
export function fpsMeter(): void {
  if (!new URLSearchParams(location.search).has('fps')) return;
  const box = el('div', 'fpsbox'); document.body.append(box);
  let last = performance.now(), frames = 0;
  const tick = (now: number) => {
    frames++;
    if (now - last >= 1000) {
      box.textContent = `${(frames * 1000 / (now - last)).toFixed(0)} fps · ${document.documentElement.dataset.particles} particles`;
      last = now; frames = 0;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

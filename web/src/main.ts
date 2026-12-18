import './styles/fonts.css';
import './styles/main.css';
import { $, $$ } from './dom';
import { live } from './live';
import { createParticles } from './particles';
import { finishFingerprint } from './fingerprint';
import { fetchReadout } from './readout/fetch';
import { createRecorder } from './replay/recorder';
import type { Ctx, Section } from './sections/ctx';
import { footer } from './sections/footer';
import { s01 } from './sections/s01';
import { s02, sizeRing } from './sections/s02';
import { s03 } from './sections/s03';
import { s04 } from './sections/s04';
import { s05 } from './sections/s05';
import { s06 } from './sections/s06';
import { s07 } from './sections/s07';
import { s08 } from './sections/s08';
import { s09 } from './sections/s09';
import { createTracker } from './sections/track';
import { collectSignals } from './signals';
import { createHesitation } from './ui/hesitation';
import { createHud } from './ui/hud';
import { createRail } from './ui/rail';
import { createToast } from './ui/toast';
import { fpsMeter, tiltButton } from './mobile';

document.documentElement.classList.add('js');

const secs = $$('main section'), dwell: Record<string, number> = {};
const toast = createToast(), hud = createHud(), rail = createRail(secs);
const particles = createParticles($<HTMLCanvasElement>('#gl'), sizeRing);

// The recording starts with the page. It's held in memory here and goes nowhere.
let onMark = () => {};
const recorder = createRecorder({
  secs,
  onPointer: (x, y) => particles.setPointer(x, y),
  onMark: () => onMark(),
  onResume: () => hesitation.hide(),
  onAway: (s) => toast(`You left for ${s.toFixed(0)} seconds. That got recorded too, and only here in this tab.`),
});
const hesitation = createHesitation(recorder);
particles.start();

// One request for the readout. src/live makes the few that follow it. Everything else is read from the browser itself.
const { readout, at: readoutAt } = await fetchReadout();
const signals = collectSignals();
await finishFingerprint(signals, readout);
particles.setSeed(signals.seed);

const ctx: Ctx = { signals, readout, readoutAt, particles, hud, toast, recorder, secs, dwell };
const replay = s06(ctx);
onMark = replay.onMark;
const sections: Record<string, Section> = {
  s1: s01(ctx), s2: s02(ctx), s3: s03(ctx), s4: s04(ctx), s5: s05(ctx), s6: replay, s7: s07(ctx), s8: s08(), s9: s09(ctx),
};
live(ctx, sections);
footer(ctx, Object.values(sections).flatMap((s) => (s.wipe ? [s.wipe] : [])));

particles.resize();
tiltButton({ particles, toast });
fpsMeter();
createTracker(secs, particles, dwell, (sec) => rail.setActive(sec), (id) => sections[id]?.enter?.()).start();

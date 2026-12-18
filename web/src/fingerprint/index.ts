import type { Readout } from '../readout/types.gen';
import type { Signals } from '../signals';
import { readCanvasSig } from '../signals/canvas';
import { deviceSeed } from '../signals/deviceId';
import { FONT_LIST } from '../signals/fonts';
import { defaultTextPx, readA11y } from './a11y';
import { detectAdBlock } from './adblock';
import { guessAge, type AgeGuess } from './age';
import { confidentApps, MARKER_FONTS, readMarkerFonts, type AppName } from './apps';
import { audioAltered, offlineAudio, readAudioSig } from './audio';
import { components, hashId, type Component } from './id';
import { detectIncognito, type Incognito } from './incognito';
import { readKeyboard } from './keyboard';
import { canvasAltered, compare, type Read2 } from './noise';
import { estimateRarity, type Rarity, type RarityKey } from './rarity';
import { readVoiceList } from './voices';
import { within } from './within';

/** Everything sections 03 and 04 show beyond `Signals`. It lives in this tab and nowhere else. */
export interface Fingerprint {
  components: Component[];
  canvas: Read2;
  audio: Read2;
  apps: AppName[];
  incognito: Incognito | null;
  chromium: boolean;
  keyboard: string | null;
  /** True only when a blocker hid the bait. False means "didn't see one", never "there isn't one". */
  adBlock: boolean;
  age: AgeGuess | null;
  rarity: Rarity | null;
  /** Guardrail 8: shown in section 04 and used for nothing else. */
  a11y: string[];
}

export const EMPTY: Fingerprint = {
  components: [], canvas: { value: null, noisy: false }, audio: { value: null, noisy: false }, apps: [], incognito: null,
  chromium: false, keyboard: null, adBlock: false, age: null, rarity: null, a11y: [],
};

let current: Fingerprint = EMPTY;
const subs: (() => void)[] = [];
/** The fingerprint as read so far. `EMPTY` until `finishFingerprint` has run. */
export const fingerprint = (): Fingerprint => current;
/** Runs when a late signal (the ad blocker check) lands. */
export const onFingerprintChange = (cb: () => void): void => { subs.push(cb); };

/** Some locked-down browsers throw on the property itself. */
const speech = (): SpeechSynthesis | undefined => { try { return window.speechSynthesis; } catch { return undefined; } };

type Nav = Navigator & { userAgentData?: { brands?: { brand: string }[] }; keyboard?: Parameters<typeof readKeyboard>[0] };

/** How long one late read may take before it counts as missing. */
const WAIT_MS = 1500;

/**
 * Reads the signals that need a second look or an answer that comes late, then rebuilds the device ID
 * from its 8 components. It changes `signals.id`, `seed`, `age` and `voices` in place, so every section
 * built afterwards shows the same ID. No request is made and nothing is stored.
 * It never throws and never waits longer than `WAIT_MS`: if a read breaks, the page is built from
 * what `collectSignals` already had.
 */
export async function finishFingerprint(signals: Signals, readout: Readout | null): Promise<Fingerprint> {
  try { return await finish(signals, readout); } catch { return current; }
}

async function finish(signals: Signals, readout: Readout | null): Promise<Fingerprint> {
  const nav = navigator as Nav, mark = (k: string) => { signals.at[k] = performance.now(); };
  const chromium = !!nav.userAgentData?.brands?.some((b) => b.brand === 'Chromium');
  const Audio = offlineAudio(window);
  const heapLimit = (performance as Performance & { memory?: { jsHeapSizeLimit?: number } }).memory?.jsHeapSizeLimit;

  const canvas = compare(signals.canvas, readCanvasSig(document), canvasAltered(document));
  const markers = readMarkerFonts(document), fonts = [...signals.fonts, ...markers];
  const [a1, a2, flat, voices, incognito, keyboard] = await Promise.all([
    within(readAudioSig(Audio), WAIT_MS, null), within(readAudioSig(Audio), WAIT_MS, null), within(audioAltered(Audio), WAIT_MS, false),
    within(readVoiceList(speech()), WAIT_MS, []),
    within(detectIncognito({ chromium, heapLimit, estimate: nav.storage?.estimate ? () => nav.storage.estimate() : undefined }), WAIT_MS, null),
    within(readKeyboard(nav.keyboard), WAIT_MS, null),
  ]);
  const audio = compare(a1, a2, flat);
  mark('audio'); mark('voices');

  const rows = components({
    ja4: readout?.tls?.ja4 ?? null, tcpOs: readout?.tcp?.os ?? null, gpu: signals.gpu, fonts, fontsTried: FONT_LIST.length + MARKER_FONTS.length,
    canvas: canvas.value, canvasNoisy: !!canvas.noisy, audio: audio.value, audioNoisy: !!audio.noisy, voices, cores: signals.cores, mem: signals.mem,
  });
  const age = guessAge(signals.gpu, signals.benchMs, new Date().getFullYear());
  const have: RarityKey[] = [readout?.tcp?.os && 'os', signals.gpu && 'gpu', fonts.length && 'fonts', canvas.value && 'canvas'].filter((k): k is RarityKey => !!k);

  signals.id = hashId(rows); signals.seed = deviceSeed(signals.id); signals.voices = voices.length;
  if (age) signals.age = age.years;
  mark('id');

  current = {
    components: rows, canvas, audio, apps: confidentApps(fonts), incognito, chromium, keyboard, adBlock: false, age,
    rarity: estimateRarity(have), a11y: readA11y((q) => matchMedia(q), defaultTextPx(document)),
  };
  void detectAdBlock(document).then((hit) => { if (hit) { current = { ...current, adBlock: true }; subs.forEach((cb) => cb()); } });
  return current;
}

import { hex } from '../signals/hash';

interface OfflineCtx {
  createOscillator(): { type: string; frequency: { value: number }; connect(n: unknown): void; start(t: number): void };
  createConstantSource?: () => { offset: { value: number }; connect(n: unknown): void; start(t: number): void };
  createDynamicsCompressor(): Record<'threshold' | 'knee' | 'ratio' | 'attack' | 'release', { value: number } | undefined> & { connect(n: unknown): void };
  destination: unknown;
  startRendering(): Promise<{ getChannelData(c: number): ArrayLike<number> }>;
}
export type OfflineCtor = new (channels: number, length: number, sampleRate: number) => OfflineCtx;

/** The slice of the rendered tone that gets hashed. The compressor has settled by then. */
const FROM = 4500, TO = 5000;

/**
 * Every audio stack rounds the same sum a little differently. This renders 5,000 samples of a
 * triangle wave through a compressor, in memory. Nothing plays and no microphone is touched.
 */
export async function readAudioSig(Ctor: OfflineCtor | undefined): Promise<string | null> {
  try {
    if (!Ctor) return null;
    const ctx = new Ctor(1, TO, 44100), osc = ctx.createOscillator(), comp = ctx.createDynamicsCompressor();
    osc.type = 'triangle'; osc.frequency.value = 10000;
    const set = (k: 'threshold' | 'knee' | 'ratio' | 'attack' | 'release', v: number) => { const p = comp[k]; if (p) p.value = v; };
    set('threshold', -50); set('knee', 40); set('ratio', 12); set('attack', 0); set('release', .25);
    osc.connect(comp); comp.connect(ctx.destination); osc.start(0);
    const data = (await ctx.startRendering()).getChannelData(0);
    let sum = 0;
    for (let i = FROM; i < TO; i++) sum += Math.abs(data[i] ?? 0);
    return sum ? hex(String(sum), 8, 5) : null;
  } catch { return null; }
}

const FLAT = 256;

/**
 * Noise that's the same on every read of one visit hides from a 2-read check, and changes on the next
 * visit. So this also renders a flat signal, every sample 1, and reads it back. An honest audio stack
 * returns exactly 1 each time. False when the browser can't run the check: then nothing is claimed.
 */
export async function audioAltered(Ctor: OfflineCtor | undefined): Promise<boolean> {
  try {
    if (!Ctor) return false;
    const ctx = new Ctor(1, FLAT, 44100);
    if (!ctx.createConstantSource) return false;
    const src = ctx.createConstantSource();
    src.offset.value = 1; src.connect(ctx.destination); src.start(0);
    const data = (await ctx.startRendering()).getChannelData(0);
    for (let i = 0; i < FLAT; i++) if (data[i] !== 1) return true;
    return false;
  } catch { return false; }
}

export const offlineAudio = (w: object): OfflineCtor | undefined => {
  const g = w as { OfflineAudioContext?: OfflineCtor; webkitOfflineAudioContext?: OfflineCtor };
  return g.OfflineAudioContext ?? g.webkitOfflineAudioContext;
};

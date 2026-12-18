interface Voice { name?: string; lang?: string }
interface Synth {
  getVoices(): Voice[];
  addEventListener?: (type: 'voiceschanged', cb: () => void) => void;
}

const names = (synth: Synth): string[] => {
  try { return synth.getVoices().map((v) => `${v.name ?? ''} ${v.lang ?? ''}`.trim()).sort(); } catch { return []; }
};

/**
 * The installed text-to-speech voices, by name. Some browsers answer late, so this waits for them,
 * but never longer than `waitMs`. Nothing is spoken.
 */
export function readVoiceList(synth: Synth | undefined, waitMs = 400): Promise<string[]> {
  if (!synth) return Promise.resolve([]);
  const now = names(synth);
  if (now.length || !synth.addEventListener) return Promise.resolve(now);
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(names(synth)); } };
    synth.addEventListener?.('voiceschanged', finish);
    setTimeout(finish, waitMs);
  });
}

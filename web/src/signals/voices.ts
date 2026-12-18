interface Synth {
  getVoices(): unknown[];
  addEventListener?: (type: 'voiceschanged', cb: () => void) => void;
}

/** Voices load late in some browsers, so the count is reported now and again when it changes. */
export function watchVoices(synth: Synth | undefined, report: (count: number) => void): void {
  if (!synth) return;
  const read = () => { try { report(synth.getVoices().length); } catch { /* blocked */ } };
  synth.addEventListener?.('voiceschanged', read);
  read();
}

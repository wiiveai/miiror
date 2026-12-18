interface KeyboardApi { getLayoutMap?: () => Promise<{ get(code: string): string | undefined }> }

/** The letters on the 6 keys that start the top row, which is what the layouts are named after. */
const TOP = ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY'];
const KNOWN = new Set(['QWERTY', 'QWERTZ', 'AZERTY']);

/** Chromium tells a page which character each physical key types, with no prompt. Other browsers don't, and the card is hidden. */
export async function readKeyboard(kb: KeyboardApi | undefined): Promise<string | null> {
  try {
    if (!kb?.getLayoutMap) return null;
    const map = await kb.getLayoutMap();
    const row = TOP.map((c) => map.get(c) ?? '').join('').toUpperCase();
    if (KNOWN.has(row)) return row;
    return row === "',.PYF" ? 'Dvorak' : null;
  } catch { return null; }
}

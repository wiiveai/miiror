/** A data: URL's bytes as a Blob. No fetch: the bytes never leave this function. */
export function dataUrlBlob(dataUrl: string): Blob | null {
  const m = /^data:([^;,]+);base64,(.+)$/.exec(dataUrl); if (!m) return null;
  const bin = atob(m[2]), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: m[1] });
}

/**
 * The canvas as a PNG. Uses toBlob where the browser has it and toDataURL where it doesn't.
 * Resolves to null, and never rejects, when the browser can do neither.
 */
export function encodePng(card: Pick<HTMLCanvasElement, 'toDataURL'> & { toBlob?: HTMLCanvasElement['toBlob'] }): Promise<Blob | null> {
  return new Promise((res) => {
    const viaDataUrl = () => { try { res(dataUrlBlob(card.toDataURL('image/png'))); } catch { res(null); } };
    if (typeof card.toBlob !== 'function') { viaDataUrl(); return; }
    try { card.toBlob((b) => (b ? res(b) : viaDataUrl()), 'image/png'); } catch { viaDataUrl(); }
  });
}

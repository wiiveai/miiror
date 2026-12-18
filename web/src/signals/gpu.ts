/** "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)" reads as "Apple M2". */
export function parseRenderer(renderer: string): string {
  const m = /ANGLE \([^,]+,\s*(?:ANGLE Metal Renderer:\s*)?([^,()]+)/.exec(renderer);
  return (m ? m[1] : renderer).replace(/\s*Direct3D.*$/, '').trim();
}

export function readGpu(doc: Pick<Document, 'createElement'>): string | null {
  try {
    const g = doc.createElement('canvas').getContext('webgl');
    if (!g) return null;
    const e = g.getExtension('WEBGL_debug_renderer_info');
    return parseRenderer(String(e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : g.getParameter(g.RENDERER))) || null;
  } catch { return null; }
}

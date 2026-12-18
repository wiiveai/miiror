export const FONT_LIST = ['Helvetica Neue', 'Avenir Next', 'Menlo', 'SF Pro Text', 'Futura', 'Optima', 'Baskerville', 'Didot', 'Gill Sans', 'Palatino', 'Segoe UI', 'Calibri', 'Cambria', 'Consolas', 'Candara', 'Aptos', 'Myriad Pro', 'Minion Pro', 'Adobe Garamond Pro', 'Source Sans Pro', 'Roboto', 'Ubuntu', 'Noto Sans', 'Comic Sans MS', 'Impact', 'Georgia', 'Verdana', 'Trebuchet MS', 'Tahoma', 'Courier New'] as const;

/** A font is installed when asking for it changes how wide a line renders against either fallback. */
export function detectFonts(width: (fontFamily: string) => number, list: readonly string[] = FONT_LIST): string[] {
  const mono = width('monospace'), serif = width('serif');
  return list.filter((f) => width(`"${f}",monospace`) !== mono || width(`"${f}",serif`) !== serif);
}

export function readFonts(doc: Pick<Document, 'createElement'>): string[] {
  try {
    const c = doc.createElement('canvas').getContext('2d');
    if (!c) return [];
    const txt = 'mmMwWLli0O&1 miiror';
    return detectFonts((f) => { c.font = `72px ${f}`; return c.measureText(txt).width; });
  } catch { return []; }
}

export const hasOffice = (fonts: readonly string[]): boolean => fonts.some((f) => /Calibri|Cambria|Aptos|Candara/.test(f));
export const hasAdobe = (fonts: readonly string[]): boolean => fonts.some((f) => /Myriad|Minion|Adobe/.test(f));

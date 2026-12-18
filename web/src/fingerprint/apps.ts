import { detectFonts, FONT_LIST } from '../signals/fonts';

/**
 * Fonts that arrive with an app and ship with no operating system. One of them alone proves little:
 * people install single fonts. An app is named only when at least `need` of its fonts answer.
 * Calibri, Cambria, Candara and Consolas are left out on purpose. Windows ships them with or without Office.
 */
export const APP_FONTS = {
  Office: { need: 3, fonts: ['MS Outlook', 'MS Reference Sans Serif', 'Tw Cen MT', 'Gill Sans MT', 'Bookman Old Style', 'Book Antiqua', 'Century Gothic', 'Agency FB', 'Haettenschweiler', 'Bradley Hand ITC'] },
  'Adobe apps': { need: 2, fonts: ['Myriad Pro', 'Minion Pro', 'Adobe Garamond Pro', 'Adobe Caslon Pro', 'Adobe Arabic', 'Adobe Hebrew', 'Kozuka Gothic Pro'] },
} as const;

export type AppName = keyof typeof APP_FONTS;
/** The marker fonts that signals/fonts doesn't already measure. */
export const MARKER_FONTS: string[] = Object.values(APP_FONTS).flatMap((a) => [...a.fonts]).filter((f) => !(FONT_LIST as readonly string[]).includes(f));

/** The apps the font list proves, in a fixed order. An empty list means no confident match, and the card is hidden. */
export function confidentApps(fonts: readonly string[]): AppName[] {
  return (Object.keys(APP_FONTS) as AppName[]).filter((app) => APP_FONTS[app].fonts.filter((f) => fonts.includes(f)).length >= APP_FONTS[app].need);
}

/** Measures the marker fonts the same way signals/fonts measures its 30. */
export function readMarkerFonts(doc: Pick<Document, 'createElement'>): string[] {
  try {
    const c = doc.createElement('canvas').getContext('2d');
    if (!c) return [];
    return detectFonts((f) => { c.font = `72px ${f}`; return c.measureText('mmMwWLli0O&1 miiror').width; }, MARKER_FONTS);
  } catch { return []; }
}

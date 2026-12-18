export function readLanguages(nav: { languages?: readonly string[]; language?: string }): string[] {
  const list = nav.languages && nav.languages.length ? nav.languages : nav.language ? [nav.language] : [];
  return list.slice(0, 4);
}

/** "en-US, en, fr-CA" reads as en, then fr. */
export const baseLanguages = (langs: readonly string[]): string[] =>
  langs.map((l) => l.split('-')[0]).filter((v, i, a) => a.indexOf(v) === i);

export function readColor(match: (query: string) => { matches: boolean }): { hdr: boolean; p3: boolean } {
  return { hdr: match('(dynamic-range: high)').matches, p3: match('(color-gamut: p3)').matches };
}

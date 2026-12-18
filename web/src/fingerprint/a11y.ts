/**
 * Accessibility settings a page can read with no prompt. Guardrail 8: they show on the page and go
 * nowhere else. They're not in `Signals`, not in the device ID (which the opt-in count would hash),
 * not in the share card, a URL or a log line. tests/fingerprint.test.ts holds that line.
 */
const QUERIES: [query: string, label: string][] = [
  ['(prefers-reduced-motion: reduce)', 'reduced motion'],
  ['(prefers-contrast: more)', 'more contrast'],
  ['(forced-colors: active)', 'forced colours'],
  ['(prefers-reduced-transparency: reduce)', 'reduced transparency'],
  ['(inverted-colors: inverted)', 'inverted colours'],
];

/** `textPx` is the browser's default text size. 16 is what it ships with. */
export function readA11y(match: (query: string) => { matches: boolean }, textPx: number | null): string[] {
  const on = QUERIES.filter(([q]) => { try { return match(q).matches; } catch { return false; } }).map(([, label]) => label);
  if (textPx && Math.abs(textPx - 16) >= 1) on.push(textPx > 16 ? 'larger text' : 'smaller text');
  return on;
}

/** The default text size, measured on an element that's never attached to anything the page styles. */
export function defaultTextPx(doc: Document): number | null {
  try {
    const probe = doc.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;font-size:medium';
    doc.body.append(probe);
    const px = parseFloat(doc.defaultView?.getComputedStyle(probe).fontSize ?? '');
    probe.remove();
    return Number.isFinite(px) ? px : null;
  } catch { return null; }
}

/** The part of the viewport the particle canvas may draw in: the stage's box, or nothing when the section has no stage. */
export function clipFor(rect: { left: number; top: number; right: number; bottom: number } | null, w: number, h: number): string {
  if (!rect) return 'inset(0 0 100% 0)';
  const top = Math.max(0, rect.top), bottom = Math.min(h, rect.bottom), left = Math.max(0, rect.left), right = Math.min(w, rect.right);
  if (bottom <= top || right <= left) return 'inset(0 0 100% 0)';
  return `inset(${top.toFixed(1)}px ${(w - right).toFixed(1)}px ${(h - bottom).toFixed(1)}px ${left.toFixed(1)}px)`;
}

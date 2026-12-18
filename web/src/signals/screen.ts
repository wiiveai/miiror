export function readScreen(scr: { width: number; height: number }, dpr: number): string {
  return `${scr.width} × ${scr.height} at ${Math.round(dpr * 100) / 100}×`;
}

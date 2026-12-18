import type { Tile } from './geo';
import type { Shapes } from './mvt';

/** One fetched tile. The canvas paths are built the first time it's drawn. */
export interface Loaded { tile: Tile; shapes: Shapes; roads?: Path2D[]; water?: Path2D }

/** The centre in world units (see geo.ts) and how many CSS pixels the whole world would span. */
export interface View { cx: number; cy: number; pxPerWorld: number }

const WIDTH = [1.7, 1.1, .6], ALPHA = [.5, .34, .2], WATER = .08;

const path = (lines: Float32Array[]): Path2D => {
  const p = new Path2D();
  for (const l of lines) { p.moveTo(l[0], l[1]); for (let i = 2; i < l.length; i += 2) p.lineTo(l[i], l[i + 1]); }
  return p;
};

/** Lines and water in one colour at low strength, on a clear canvas: the page behind is the dark. No labels, no logo. */
export function draw(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number, color: string, tiles: readonly Loaded[], v: View): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.strokeStyle = ctx.fillStyle = color; ctx.lineJoin = ctx.lineCap = 'round';
  for (const t of tiles) {
    const n = 2 ** t.tile.z, s = v.pxPerWorld / n;
    const x = w / 2 + (t.tile.x / n - v.cx) * v.pxPerWorld, y = h / 2 + (t.tile.y / n - v.cy) * v.pxPerWorld;
    if (x > w || y > h || x + s < 0 || y + s < 0) continue;
    t.water ??= path(t.shapes.water); t.roads ??= t.shapes.roads.map(path);
    ctx.save();
    // A tile's shapes run a little past its edge. Clip on whole device pixels, so neighbours meet with no seam.
    const x0 = Math.round(x * dpr), y0 = Math.round(y * dpr);
    ctx.beginPath(); ctx.rect(x0, y0, Math.round((x + s) * dpr) - x0, Math.round((y + s) * dpr) - y0); ctx.clip();
    ctx.setTransform(s * dpr, 0, 0, s * dpr, x * dpr, y * dpr);
    ctx.globalAlpha = WATER; ctx.fill(t.water, 'nonzero');
    t.roads.forEach((p, i) => { ctx.globalAlpha = ALPHA[i]; ctx.lineWidth = WIDTH[i] / s; ctx.stroke(p); });
    ctx.restore();
  }
}

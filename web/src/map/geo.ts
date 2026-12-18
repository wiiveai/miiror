/** Web Mercator on a 1 x 1 world, y down, and the tiles that cover an area. No DOM, no network. */

export const EARTH_KM = 40075.017;
/** Tiles are never asked for an area narrower than this, so the requests can't place anyone closer than a town. */
export const MIN_AREA_KM = 20;
/** Past this radius a circle on a flat map is too bent to be honest, and the made-up streets stay. */
export const MAX_RADIUS_KM = 1500;

export interface Tile { z: number; x: number; y: number }

const clampLat = (lat: number): number => Math.max(-85, Math.min(85, lat));
export const mercX = (lon: number): number => (lon + 180) / 360;
export const mercY = (lat: number): number => {
  const s = Math.sin(clampLat(lat) * Math.PI / 180);
  return .5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
/** How much of the 1 x 1 world a kilometre spans at this latitude. */
export const worldPerKm = (lat: number): number => 1 / (EARTH_KM * Math.cos(clampLat(lat) * Math.PI / 180));
/** The width of one tile at this latitude, in km. */
export const tileKm = (z: number, lat: number): number => 1 / (2 ** z * worldPerKm(lat));

/**
 * The tiles that cover a square `widthKm` wide around a point, and never less than MIN_AREA_KM.
 * The zoom is the deepest one, up to zMax, at which the square is at most `across` tiles wide,
 * so the count stays at (across + 1) squared or under. x may run past the edge of the world: wrap it to look a tile up.
 */
export function cover(lat: number, lon: number, widthKm: number, across: number, zMin: number, zMax: number): Tile[] {
  const w = Math.min(1, Math.max(MIN_AREA_KM, widthKm) * worldPerKm(lat));
  const z = Math.max(zMin, Math.min(zMax, Math.floor(Math.log2(across / w)))), n = 2 ** z;
  const cx = mercX(lon), cy = mercY(lat), tiles: Tile[] = [];
  const x0 = Math.floor((cx - w / 2) * n), x1 = Math.min(Math.floor((cx + w / 2) * n), x0 + n - 1);
  const y0 = Math.max(0, Math.floor((cy - w / 2) * n)), y1 = Math.min(n - 1, Math.floor((cy + w / 2) * n));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tiles.push({ z, x, y });
  return tiles;
}

/** True when the point sits on one of the tiles. */
export function covered(tiles: readonly Tile[], lat: number, lon: number): boolean {
  const cx = mercX(lon), cy = mercY(lat);
  return tiles.some((t) => { const n = 2 ** t.z; return [-1, 0, 1].some((k) => Math.floor((cx + k) * n) === t.x) && Math.floor(cy * n) === t.y; });
}

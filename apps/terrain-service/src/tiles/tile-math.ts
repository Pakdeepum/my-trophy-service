/**
 * Web Mercator ground resolution at zoom 0 and the equator, meters per pixel
 * for 256 px tiles.
 */
export const equatorMetersPerPixelZ0 = 156543.03392804097;

/**
 * Tile size in pixels.
 */
export const tileSize = 256;

/**
 * Inclusive range of tile indices.
 */
export interface TileRange {
  z: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Meters per pixel at a latitude and zoom.
 */
export function GroundResolutionMeters(lat: number, z: number): number {
  return (equatorMetersPerPixelZ0 * Math.cos((lat * Math.PI) / 180)) / 2 ** z;
}

/**
 * Smallest zoom where one tile pixel is no larger than one grid cell.
 */
export function ChooseTileZoom(
  lat: number,
  cellMeters: number,
  maxZoom: number,
): number {
  const ratio =
    (equatorMetersPerPixelZ0 * Math.cos((lat * Math.PI) / 180)) / cellMeters;
  const zoom = Math.ceil(Math.log2(ratio));

  return Math.min(Math.max(zoom, 0), maxZoom);
}

/**
 * Global pixel position [px, py] of a lon/lat at a zoom (Web Mercator).
 */
export function LonLatToGlobalPixel(
  lon: number,
  lat: number,
  z: number,
): [number, number] {
  const worldSize = tileSize * 2 ** z;
  const latRad = (lat * Math.PI) / 180;
  const px = ((lon + 180) / 360) * worldSize;
  const py =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) *
    worldSize;

  return [px, py];
}

/**
 * Tiles covering a global pixel box, with a 1 px margin for bilinear sampling.
 * Y is clamped to the valid tile rows.
 */
export function TileRangeForPixelBounds(
  z: number,
  minPx: number,
  minPy: number,
  maxPx: number,
  maxPy: number,
): TileRange {
  const lastIndex = 2 ** z - 1;

  return {
    z,
    minX: Math.floor((minPx - 1) / tileSize),
    maxX: Math.floor((maxPx + 1) / tileSize),
    minY: Math.max(0, Math.floor((minPy - 1) / tileSize)),
    maxY: Math.min(lastIndex, Math.floor((maxPy + 1) / tileSize)),
  };
}

/**
 * Wrap a tile x index into [0, 2^z) (for areas next to the antimeridian).
 */
export function WrapTileX(x: number, z: number): number {
  const count = 2 ** z;

  return ((x % count) + count) % count;
}

/**
 * Number of tiles in a range.
 */
export function CountTiles(range: TileRange): number {
  return (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1);
}

import {
  landCoverNoData,
  terrainTypes,
  worldCoverTypeByClass,
  type TerrainType,
} from '@app/contracts';

/**
 * ESA WorldCover 10 m v200 layout: 3 x 3 degree COG tiles in EPSG:4326, named
 * by their south-west corner, 36000 px wide (1/12000 degree per pixel), with
 * overviews that halve the width each time.
 */
export const worldCoverTileDegrees = 3;

/**
 * Widths of the full image and its overviews, finest first. Each level's
 * pixel size comes from its own width (562 is not 36000 / 64).
 */
export const worldCoverLevelWidths = [
  36000, 18000, 9000, 4500, 2250, 1125, 562,
] as const;

/**
 * Side of the blocks this service reads and caches (pixels at a level).
 */
export const worldCoverBlockSize = 1024;

const metersPerDegreeLat = 111_320;
const minSamplesPerCell = 2;
const maxSamplesPerCell = 4;

/**
 * Overview level used for a grid, and how many samples per cell side.
 */
export interface WorldCoverLevel {
  width: number;
  pixelMeters: number;
  samplesPerCell: number;
}

/**
 * Tile index and pixel of one coordinate at a level.
 */
export interface PixelIndex {
  index: number;
  pixel: number;
}

/**
 * Tile name for tile indexes (index = floor(degrees / 3)), e.g. `N18E099`.
 */
export function WorldCoverTileName(latIndex: number, lonIndex: number): string {
  const lat = latIndex * worldCoverTileDegrees;
  const lon = lonIndex * worldCoverTileDegrees;
  const latPart = `${lat < 0 ? 'S' : 'N'}${String(Math.abs(lat)).padStart(2, '0')}`;
  const lonPart = `${lon < 0 ? 'W' : 'E'}${String(Math.abs(lon)).padStart(3, '0')}`;

  return `${latPart}${lonPart}`;
}

/**
 * The coarsest level whose pixel is at most half a grid cell (so each cell
 * sees at least 2 x 2 pixels), or the full resolution when cells are finer.
 * Samples per cell side: about one per pixel, 2 to 4.
 */
export function ChooseWorldCoverLevel(cellMeters: number): WorldCoverLevel {
  const levels = worldCoverLevelWidths.map((width) => ({
    width,
    pixelMeters: (worldCoverTileDegrees / width) * metersPerDegreeLat,
  }));
  const coarseFirst = [...levels].reverse();
  const level =
    coarseFirst.find((candidate) => candidate.pixelMeters <= cellMeters / 2) ??
    levels[0];
  const samplesPerCell = Math.min(
    maxSamplesPerCell,
    Math.max(minSamplesPerCell, Math.floor(cellMeters / level.pixelMeters)),
  );

  return { ...level, samplesPerCell };
}

/**
 * Tile column and pixel column of a longitude at a level width.
 */
export function LonToPixel(lon: number, width: number): PixelIndex {
  const index = Math.floor(lon / worldCoverTileDegrees);
  const offset = lon - index * worldCoverTileDegrees;
  const pixel = Math.floor((offset * width) / worldCoverTileDegrees);

  return { index, pixel: Math.min(Math.max(pixel, 0), width - 1) };
}

/**
 * Tile row and pixel row of a latitude at a level width (row 0 is the
 * tile's north edge).
 */
export function LatToPixel(lat: number, width: number): PixelIndex {
  const index = Math.floor(lat / worldCoverTileDegrees);
  const offset = (index + 1) * worldCoverTileDegrees - lat;
  const pixel = Math.floor((offset * width) / worldCoverTileDegrees);

  return { index, pixel: Math.min(Math.max(pixel, 0), width - 1) };
}

/**
 * Lookup table: WorldCover class value -> class grid value (index into
 * `terrainTypes`, or `landCoverNoData` for class 0).
 */
export const classGridValueByWorldCover: Uint8Array = (() => {
  const table = new Uint8Array(256).fill(terrainTypes.indexOf('terrain'));

  table[0] = landCoverNoData;

  for (const [value, type] of Object.entries(worldCoverTypeByClass)) {
    table[Number(value)] = terrainTypes.indexOf(type);
  }

  return table;
})();

/**
 * Tie-break order when a cell has as many samples of two types: water first,
 * then snow, urban, forest, green, and the default terrain last.
 */
const typePriority: Record<TerrainType, number> = {
  water: 5,
  snow: 4,
  urban: 3,
  forest: 2,
  green: 1,
  terrain: 0,
};

/**
 * Priority of a class grid value; no data loses every tie.
 */
export const classGridPriority: number[] = terrainTypes.map(
  (type) => typePriority[type],
);

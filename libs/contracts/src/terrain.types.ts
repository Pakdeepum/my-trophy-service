/**
 * TCP payload of `terrainPatterns.buildGrid`: a square or rectangular local grid
 * centered on a point, in meters.
 */
export interface BuildGridPayload {
  centerLat: number;
  centerLon: number;
  widthMeters: number;
  heightMeters: number;
  cellMeters: number;
  withLandCover: boolean;
}

/**
 * Statistics of a built height grid.
 */
export interface GridStats {
  minHeight: number;
  maxHeight: number;
  meanHeight: number;
  zoom: number;
  tileCount: number;
  cachedTileCount: number;
  clampedCellCount: number;
}

/**
 * JSON header stored next to a grid's `.f32` height file.
 * Heights are float32 little-endian, row 0 = south, col 0 = west.
 */
export interface TerrainGridHeader {
  version: 1;
  gridId: string;
  centerLat: number;
  centerLon: number;
  widthMeters: number;
  heightMeters: number;
  cellMeters: number;
  cols: number;
  rows: number;
  originX: number;
  originY: number;
  rowOrder: 'southToNorth';
  valueType: 'float32le';
  stats: GridStats;
  createdAt: string;
}

/**
 * TCP result of `terrainPatterns.buildGrid`. Only paths, never grid data.
 */
export interface BuildGridResult {
  gridId: string;
  cols: number;
  rows: number;
  cellMeters: number;
  originX: number;
  originY: number;
  headerPath: string;
  heightPath: string;
  classPath: string | null;
  stats: GridStats;
  cached: boolean;
}

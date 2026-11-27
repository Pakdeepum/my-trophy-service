import { CreateRpcError, StorageService, gridIdPattern } from '@app/common';
import {
  apiErrorCodes,
  type BuildGridResult,
  type TerrainGridHeader,
} from '@app/contracts';

/**
 * Height grid loaded into memory. Row 0 is south, col 0 is west.
 */
export interface HeightGrid {
  heights: Float32Array;
  cols: number;
  rows: number;
  cellMeters: number;
  originX: number;
  originY: number;
  minHeight: number;
  maxHeight: number;
}

/**
 * Read a grid written by terrain-service. Checks the paths and the file size.
 */
export async function ReadHeightGrid(
  storageService: StorageService,
  grid: BuildGridResult,
): Promise<HeightGrid> {
  const validPaths =
    typeof grid?.gridId === 'string' &&
    gridIdPattern.test(grid.gridId) &&
    grid.headerPath === `grids/${grid.gridId}.json` &&
    grid.heightPath === `grids/${grid.gridId}.f32`;

  if (!validPaths) {
    throw CreateRpcError(
      apiErrorCodes.invalidPayload,
      'Invalid grid reference',
    );
  }

  const header = JSON.parse(
    (await storageService.ReadFile(grid.headerPath)).toString('utf8'),
  ) as TerrainGridHeader;
  const buffer = await storageService.ReadFile(grid.heightPath);

  if (buffer.byteLength !== header.cols * header.rows * 4) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Grid ${grid.gridId} has an unexpected size`,
    );
  }

  // Copy into an aligned buffer; Node buffers may share a pool at any offset
  const heights = new Float32Array(
    buffer.buffer.slice(
      buffer.byteOffset,
      buffer.byteOffset + buffer.byteLength,
    ),
  );

  return {
    heights,
    cols: header.cols,
    rows: header.rows,
    cellMeters: header.cellMeters,
    originX: header.originX,
    originY: header.originY,
    minHeight: header.stats.minHeight,
    maxHeight: header.stats.maxHeight,
  };
}

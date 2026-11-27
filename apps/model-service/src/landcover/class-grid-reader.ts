import {
  ClassGridPath,
  CreateRpcError,
  StorageService,
  gridIdPattern,
} from '@app/common';
import {
  apiErrorCodes,
  landCoverNoData,
  terrainTypes,
  type BuildGridResult,
} from '@app/contracts';

/**
 * True when a grid result points at its own land-cover class file.
 */
export function IsClassGridRef(grid: BuildGridResult): boolean {
  return (
    typeof grid?.gridId === 'string' &&
    gridIdPattern.test(grid.gridId) &&
    grid.classPath === ClassGridPath(grid.gridId)
  );
}

/**
 * Read the land-cover class grid written by terrain-service: one byte per
 * height-grid node in the same layout. A value is an index into
 * `terrainTypes`, or `landCoverNoData`. Checks the path, the size against
 * `nodeCount` and every value.
 */
export async function ReadClassGrid(
  storageService: StorageService,
  grid: BuildGridResult,
  nodeCount: number,
): Promise<Uint8Array> {
  if (!IsClassGridRef(grid) || grid.classPath === null) {
    throw CreateRpcError(
      apiErrorCodes.invalidPayload,
      'Invalid class grid reference',
    );
  }

  const buffer = await storageService.ReadFile(grid.classPath);

  if (buffer.byteLength !== nodeCount) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Class grid ${grid.gridId} has an unexpected size`,
    );
  }

  const classes = new Uint8Array(buffer);
  const valid = classes.every(
    (value) => value < terrainTypes.length || value === landCoverNoData,
  );

  if (!valid) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Class grid ${grid.gridId} has an unknown class`,
    );
  }

  return classes;
}

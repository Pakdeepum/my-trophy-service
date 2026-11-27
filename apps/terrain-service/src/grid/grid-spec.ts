import { createHash } from 'node:crypto';
import { CreateRpcError } from '@app/common';
import {
  apiErrorCodes,
  generationLimits,
  type BuildGridPayload,
} from '@app/contracts';

/**
 * Layout of a local metric grid. Row 0 is south, col 0 is west.
 * Node (col, row) is at local meters (originX + col * cellMeters, originY + row * cellMeters).
 */
export interface GridSpec {
  centerLat: number;
  centerLon: number;
  cols: number;
  rows: number;
  cellMeters: number;
  widthMeters: number;
  heightMeters: number;
  originX: number;
  originY: number;
}

const maxSideMeters = 200_000;

/**
 * True for a finite number inside [min, max].
 */
function InRange(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
  );
}

/**
 * Validate the TCP payload. Throws INVALID_PAYLOAD.
 */
export function ValidateGridPayload(payload: BuildGridPayload): void {
  const valid =
    InRange(payload?.centerLat, -85, 85) &&
    InRange(payload.centerLon, -180, 180) &&
    InRange(payload.widthMeters, 1, maxSideMeters) &&
    InRange(payload.heightMeters, 1, maxSideMeters) &&
    InRange(payload.cellMeters, 0.01, maxSideMeters) &&
    typeof payload.withLandCover === 'boolean';

  if (!valid) {
    throw CreateRpcError(
      apiErrorCodes.invalidPayload,
      'Invalid terrain grid payload',
    );
  }
}

/**
 * Build the grid layout. The cell size is adjusted so whole cells span the width
 * exactly; the height is rounded up to whole cells. Rejects grids over the cell limit.
 */
export function BuildGridSpec(payload: BuildGridPayload): GridSpec {
  const cols = Math.ceil(payload.widthMeters / payload.cellMeters) + 1;
  const cellMeters = payload.widthMeters / (cols - 1);
  const rows = Math.ceil(payload.heightMeters / cellMeters) + 1;
  const heightMeters = (rows - 1) * cellMeters;

  if (cols * rows > generationLimits.maxGridCells) {
    throw CreateRpcError(
      apiErrorCodes.invalidPayload,
      `Grid ${cols}x${rows} exceeds ${generationLimits.maxGridCells} cells`,
    );
  }

  return {
    centerLat: payload.centerLat,
    centerLon: payload.centerLon,
    cols,
    rows,
    cellMeters,
    widthMeters: payload.widthMeters,
    heightMeters,
    originX: -payload.widthMeters / 2,
    originY: -heightMeters / 2,
  };
}

/**
 * Deterministic grid id from the layout and tile zoom (same input, same cached grid).
 */
export function ComputeGridId(spec: GridSpec, zoom: number): string {
  const canonical = JSON.stringify([
    1,
    spec.centerLat.toFixed(7),
    spec.centerLon.toFixed(7),
    spec.widthMeters.toFixed(3),
    spec.heightMeters.toFixed(3),
    spec.cellMeters.toFixed(6),
    spec.cols,
    spec.rows,
    zoom,
  ]);

  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

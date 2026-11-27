import { LocalMetersToLonLat, SampleBilinear } from '@app/common';
import type { GridStats } from '@app/contracts';
import {
  LonLatToGlobalPixel,
  tileSize,
  type TileRange,
} from '../tiles/tile-math.js';
import type { GridSpec } from './grid-spec.js';

/**
 * Heights of a block of tiles stitched into one image (row-major, north first).
 */
export interface Mosaic {
  values: Float32Array;
  width: number;
  height: number;
  range: TileRange;
}

/**
 * Stitch decoded tiles (ordered row by row, west to east) into one mosaic.
 */
export function BuildMosaic(tiles: Float32Array[], range: TileRange): Mosaic {
  const tilesX = range.maxX - range.minX + 1;
  const tilesY = range.maxY - range.minY + 1;
  const width = tilesX * tileSize;
  const height = tilesY * tileSize;
  const values = new Float32Array(width * height);

  for (let tileRow = 0; tileRow < tilesY; tileRow++) {
    for (let tileCol = 0; tileCol < tilesX; tileCol++) {
      const tile = tiles[tileRow * tilesX + tileCol];

      for (let pixelRow = 0; pixelRow < tileSize; pixelRow++) {
        const source = pixelRow * tileSize;
        const target =
          (tileRow * tileSize + pixelRow) * width + tileCol * tileSize;

        values.set(tile.subarray(source, source + tileSize), target);
      }
    }
  }

  return { values, width, height, range };
}

/**
 * Sample the mosaic at every grid node (bilinear, pixel centers at +0.5).
 * Returns heights row-major with row 0 = south.
 */
export function ResampleToLocalGrid(
  mosaic: Mosaic,
  spec: GridSpec,
): Float32Array {
  const heights = new Float32Array(spec.cols * spec.rows);
  const origin: [number, number] = [spec.centerLon, spec.centerLat];
  const offsetX = mosaic.range.minX * tileSize + 0.5;
  const offsetY = mosaic.range.minY * tileSize + 0.5;

  for (let row = 0; row < spec.rows; row++) {
    const y = spec.originY + row * spec.cellMeters;

    for (let col = 0; col < spec.cols; col++) {
      const x = spec.originX + col * spec.cellMeters;
      const [lon, lat] = LocalMetersToLonLat([x, y], origin);
      const [px, py] = LonLatToGlobalPixel(lon, lat, mosaic.range.z);

      heights[row * spec.cols + col] = SampleBilinear(
        mosaic.values,
        mosaic.width,
        mosaic.height,
        px - offsetX,
        py - offsetY,
      );
    }
  }

  return heights;
}

/**
 * Clamp heights below sea level to 0 (ocean tiles contain bathymetry).
 * Returns how many cells were clamped.
 */
export function ClampBelowSeaLevel(heights: Float32Array): number {
  let clamped = 0;

  for (let index = 0; index < heights.length; index++) {
    if (heights[index] < 0) {
      heights[index] = 0;
      clamped++;
    }
  }

  return clamped;
}

/**
 * Min, max and mean of the heights.
 */
export function ComputeHeightStats(
  heights: Float32Array,
): Pick<GridStats, 'minHeight' | 'maxHeight' | 'meanHeight'> {
  let minHeight = Infinity;
  let maxHeight = -Infinity;
  let sum = 0;

  for (const value of heights) {
    minHeight = Math.min(minHeight, value);
    maxHeight = Math.max(maxHeight, value);
    sum += value;
  }

  return {
    minHeight,
    maxHeight,
    meanHeight: heights.length > 0 ? sum / heights.length : 0,
  };
}

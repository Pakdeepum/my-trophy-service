import { terrainSmoothing } from '@app/contracts';
import type { HeightGrid } from '../grid/grid-reader.js';

/**
 * Gaussian sigma (m) a grid gets: the part of the smoothing footprint that
 * its cell size does not already cover. 0 when the cells are at least as
 * large as the footprint (wide areas).
 */
export function SmoothingSigmaMeters(cellMeters: number): number {
  const { footprintMeters } = terrainSmoothing;

  return Math.sqrt(Math.max(0, footprintMeters ** 2 - cellMeters ** 2));
}

/**
 * Normalized 1D Gaussian kernel, 3 sigma on each side.
 */
function GaussianKernel(sigmaCells: number): Float32Array {
  const radius = Math.ceil(sigmaCells * 3);
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;

  for (let offset = -radius; offset <= radius; offset++) {
    const weight = Math.exp(-(offset * offset) / (2 * sigmaCells * sigmaCells));

    kernel[offset + radius] = weight;
    sum += weight;
  }

  for (let index = 0; index < kernel.length; index++) {
    kernel[index] /= sum;
  }

  return kernel;
}

/**
 * Blur a row-major grid along one axis with a kernel. Nodes past the edge
 * repeat the edge node, so both grid edges behave alike.
 */
function BlurAxis(
  source: Float32Array,
  cols: number,
  rows: number,
  kernel: Float32Array,
  alongRows: boolean,
): Float32Array {
  const radius = (kernel.length - 1) / 2;
  const target = new Float32Array(source.length);

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      let value = 0;

      for (let offset = -radius; offset <= radius; offset++) {
        const index = alongRows
          ? row * cols + Math.min(cols - 1, Math.max(0, col + offset))
          : Math.min(rows - 1, Math.max(0, row + offset)) * cols + col;

        value += source[index] * kernel[offset + radius];
      }

      target[row * cols + col] = value;
    }
  }

  return target;
}

/**
 * Separable 2D Gaussian blur.
 */
function Blur2d(
  source: Float32Array,
  cols: number,
  rows: number,
  kernel: Float32Array,
): Float32Array {
  return BlurAxis(
    BlurAxis(source, cols, rows, kernel, true),
    cols,
    rows,
    kernel,
    false,
  );
}

/**
 * Smooth the heights in place so data noise does not print as waves, and
 * update the grid's min and max. Returns the sigma used in meters (0 when the
 * grid is left as it is).
 * - Sea nodes (height 0 or below: terrain-service clamps the ocean to 0) stay
 *   as they are, so open sea still reads as water.
 * - Land nodes take a weighted mean of land nodes only (normalized
 *   convolution), so the coast is not pulled down toward the sea.
 */
export function SmoothHeights(grid: HeightGrid): number {
  const sigmaMeters = SmoothingSigmaMeters(grid.cellMeters);
  const sigmaCells = sigmaMeters / grid.cellMeters;

  if (sigmaCells < terrainSmoothing.minSigmaCells) {
    return 0;
  }

  const { heights, cols, rows } = grid;
  const kernel = GaussianKernel(sigmaCells);
  const land = new Float32Array(heights.length);
  const landHeights = new Float32Array(heights.length);

  for (let index = 0; index < heights.length; index++) {
    if (heights[index] > 0) {
      land[index] = 1;
      landHeights[index] = heights[index];
    }
  }

  const weights = Blur2d(land, cols, rows, kernel);
  const sums = Blur2d(landHeights, cols, rows, kernel);
  let minHeight = Infinity;
  let maxHeight = -Infinity;

  for (let index = 0; index < heights.length; index++) {
    // A land node always has weight from itself, so the mean stays above 0
    if (land[index] === 1 && weights[index] > 0) {
      heights[index] = sums[index] / weights[index];
    }

    minHeight = Math.min(minHeight, heights[index]);
    maxHeight = Math.max(maxHeight, heights[index]);
  }

  grid.minHeight = minHeight;
  grid.maxHeight = maxHeight;

  return sigmaMeters;
}

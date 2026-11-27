/**
 * Grid ids are 32 lowercase hex characters.
 */
export const gridIdPattern = /^[0-9a-f]{32}$/;

/**
 * Storage paths of a grid's header and height files.
 */
export function GridPaths(gridId: string): {
  headerPath: string;
  heightPath: string;
} {
  return {
    headerPath: `grids/${gridId}.json`,
    heightPath: `grids/${gridId}.f32`,
  };
}

/**
 * Land-cover class grids: one byte per height-grid node, same layout. The
 * `lc1` tag covers the WorldCover version, the class mapping and the resample
 * method; change it when any of those change.
 */
export const classGridPathPattern = /^grids\/[0-9a-f]{32}\.lc1\.u8$/;

/**
 * Storage path of a grid's land-cover class file.
 */
export function ClassGridPath(gridId: string): string {
  return `grids/${gridId}.lc1.u8`;
}

/**
 * Bilinear sample of a row-major grid (index = y * width + x) at a fractional
 * position. Positions outside the grid are clamped to the edge.
 */
export function SampleBilinear(
  values: ArrayLike<number>,
  width: number,
  height: number,
  x: number,
  y: number,
): number {
  const clampedX = Math.min(Math.max(x, 0), width - 1);
  const clampedY = Math.min(Math.max(y, 0), height - 1);
  const x0 = Math.floor(clampedX);
  const y0 = Math.floor(clampedY);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const fx = clampedX - x0;
  const fy = clampedY - y0;
  const lower =
    values[y0 * width + x0] * (1 - fx) + values[y0 * width + x1] * fx;
  const upper =
    values[y1 * width + x0] * (1 - fx) + values[y1 * width + x1] * fx;

  return lower * (1 - fy) + upper * fy;
}

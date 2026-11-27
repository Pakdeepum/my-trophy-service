import { PNG } from 'pngjs';
import { tileSize } from './tile-math.js';

/**
 * Height in meters of one Terrarium pixel.
 */
export function DecodeTerrariumPixel(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

/**
 * Decode a Terrarium PNG tile into 256 x 256 heights (row-major, north row first).
 * Throws when the bytes are not a 256 x 256 PNG.
 */
export function DecodeTerrariumPng(buffer: Buffer): Float32Array {
  const image = PNG.sync.read(buffer);

  if (image.width !== tileSize || image.height !== tileSize) {
    throw new Error(
      `Unexpected Terrarium tile size ${image.width}x${image.height}`,
    );
  }

  const heights = new Float32Array(tileSize * tileSize);

  for (let index = 0; index < heights.length; index++) {
    const offset = index * 4;

    heights[index] = DecodeTerrariumPixel(
      image.data[offset],
      image.data[offset + 1],
      image.data[offset + 2],
    );
  }

  return heights;
}

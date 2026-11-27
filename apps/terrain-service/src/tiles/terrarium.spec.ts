import { PNG } from 'pngjs';
import { DecodeTerrariumPixel, DecodeTerrariumPng } from './terrarium.js';

/**
 * Encode a PNG where every pixel has the same RGB.
 */
function SolidPng(size: number, r: number, g: number, b: number): Buffer {
  const png = new PNG({ width: size, height: size });

  for (let index = 0; index < size * size; index++) {
    png.data[index * 4] = r;
    png.data[index * 4 + 1] = g;
    png.data[index * 4 + 2] = b;
    png.data[index * 4 + 3] = 255;
  }

  return PNG.sync.write(png);
}

describe('Terrarium', () => {
  it('decodes pixel values', () => {
    expect(DecodeTerrariumPixel(128, 0, 0)).toBe(0);
    expect(DecodeTerrariumPixel(0, 0, 0)).toBe(-32768);
    expect(DecodeTerrariumPixel(128, 10, 128)).toBe(10.5);
  });

  it('decodes a 256 x 256 PNG tile', () => {
    const heights = DecodeTerrariumPng(SolidPng(256, 129, 44, 0));

    expect(heights).toHaveLength(256 * 256);
    expect(heights[0]).toBe(300);
    expect(heights[256 * 256 - 1]).toBe(300);
  });

  it('rejects other sizes and non-PNG bytes', () => {
    expect(() => DecodeTerrariumPng(SolidPng(16, 128, 0, 0))).toThrow();
    expect(() => DecodeTerrariumPng(Buffer.from('<html>'))).toThrow();
  });
});

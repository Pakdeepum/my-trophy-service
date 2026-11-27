// Minimal types for the parts of pngjs we use (avoids adding @types/pngjs).
declare module 'pngjs' {
  /**
   * Decoded image: RGBA bytes, 4 per pixel, row-major.
   */
  export interface DecodedPng {
    width: number;
    height: number;
    data: Buffer;
  }

  export const PNG: {
    sync: {
      read(buffer: Buffer): DecodedPng;
      write(png: DecodedPng): Buffer;
    };
    new (options: { width: number; height: number }): DecodedPng;
  };
}

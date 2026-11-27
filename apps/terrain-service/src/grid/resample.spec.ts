import { tileSize } from '../tiles/tile-math.js';
import { BuildGridSpec } from './grid-spec.js';
import { BuildMosaic, ResampleToLocalGrid } from './resample.js';

describe('BuildMosaic', () => {
  it('stitches tiles row by row', () => {
    const tiles = [1, 2, 3, 4].map((value) =>
      new Float32Array(tileSize * tileSize).fill(value),
    );
    const mosaic = BuildMosaic(tiles, {
      z: 1,
      minX: 0,
      maxX: 1,
      minY: 0,
      maxY: 1,
    });

    expect(mosaic.width).toBe(512);
    expect(mosaic.values[0]).toBe(1);
    expect(mosaic.values[511]).toBe(2);
    expect(mosaic.values[511 * 512]).toBe(3);
    expect(mosaic.values[512 * 512 - 1]).toBe(4);
  });
});

describe('ResampleToLocalGrid', () => {
  it('samples a north-south gradient with row 0 in the south', () => {
    // Value = mosaic row index, so it grows towards the south
    const z = 15;
    const spec = BuildGridSpec({
      centerLat: 18.79,
      centerLon: 98.98,
      widthMeters: 500,
      heightMeters: 500,
      cellMeters: 50,
      withLandCover: false,
    });
    const centerX = Math.floor(((98.98 + 180) / 360) * 2 ** z);
    const latRad = (18.79 * Math.PI) / 180;
    const centerY = Math.floor(
      ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) *
        2 ** z,
    );
    const range = {
      z,
      minX: centerX - 1,
      maxX: centerX + 1,
      minY: centerY - 1,
      maxY: centerY + 1,
    };
    const tiles: Float32Array[] = [];

    for (let tileRow = 0; tileRow < 3; tileRow++) {
      for (let tileCol = 0; tileCol < 3; tileCol++) {
        const tile = new Float32Array(tileSize * tileSize);

        for (let pixelRow = 0; pixelRow < tileSize; pixelRow++) {
          tile.fill(
            tileRow * tileSize + pixelRow,
            pixelRow * tileSize,
            (pixelRow + 1) * tileSize,
          );
        }

        tiles.push(tile);
      }
    }

    const heights = ResampleToLocalGrid(BuildMosaic(tiles, range), spec);
    const south = heights[0];
    const north = heights[(spec.rows - 1) * spec.cols];

    expect(south).toBeGreaterThan(north);

    // 500 m at about 4.5 m per pixel is about 110 pixel rows
    expect(south - north).toBeGreaterThan(100);
    expect(south - north).toBeLessThan(120);
  });
});

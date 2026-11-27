import {
  ChooseTileZoom,
  GroundResolutionMeters,
  LonLatToGlobalPixel,
  TileRangeForPixelBounds,
  WrapTileX,
} from './tile-math.js';

describe('tile math', () => {
  it('puts (0, 0) at the center of the zoom-0 tile', () => {
    const [px, py] = LonLatToGlobalPixel(0, 0, 0);

    expect(px).toBeCloseTo(128);
    expect(py).toBeCloseTo(128);
  });

  it('chooses the smallest zoom with pixels no larger than a cell', () => {
    const zoom = ChooseTileZoom(18.79, 6.48, 15);

    expect(zoom).toBe(15);
    expect(GroundResolutionMeters(18.79, zoom)).toBeLessThanOrEqual(6.48);
    expect(ChooseTileZoom(0, 100, 15)).toBe(11);
    expect(ChooseTileZoom(0, 0.01, 15)).toBe(15);
  });

  it('builds a tile range with a 1 px margin and clamps rows', () => {
    // minPx 0.5 - 1 px margin crosses into tile -1; y is clamped to row 0
    expect(TileRangeForPixelBounds(1, 0.5, 0.5, 300, 511.5)).toEqual({
      z: 1,
      minX: -1,
      maxX: 1,
      minY: 0,
      maxY: 1,
    });
  });

  it('wraps tile x', () => {
    expect(WrapTileX(-1, 2)).toBe(3);
    expect(WrapTileX(4, 2)).toBe(0);
  });
});

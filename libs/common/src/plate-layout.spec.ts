import {
  frameShapes,
  frameSizesMm,
  plateFont,
  plateGeometry,
  plateLineHeightMm,
} from '@app/contracts';
import {
  BottomEdgeAtOffsetMm,
  BuildPlateLinePath,
  FindPlateTextProblem,
  IsRingPlate,
  NormalizePlateLines,
  PlateBandOffsetsMm,
  PlateLineLimits,
  PlateLineTopOffsetMm,
  PlatePathAt,
} from './plate-layout.js';

describe('plate layout', () => {
  it('puts the band on the flat top of the rim, inset on both sides', () => {
    expect(PlateBandOffsetsMm(100)).toEqual({
      innerMm: expect.closeTo(1.1, 9) as number,
      outerMm: expect.closeTo(8.1, 9) as number,
    });
    expect(PlateBandOffsetsMm(150).outerMm).toBeCloseTo(14.6, 9);
    expect(PlateBandOffsetsMm(200).outerMm).toBeCloseTo(14.6, 9);
  });

  it.each(frameSizesMm)('fits the lines of %s mm in the band', (sizeMm) => {
    const { outerMm } = PlateBandOffsetsMm(sizeMm);
    const lastLine = plateGeometry.maxLines[sizeMm] - 1;
    const bottomOfInk = PlateLineTopOffsetMm(lastLine) + plateLineHeightMm;

    // The last line ends exactly one margin inside the outer edge
    expect(bottomOfInk + plateGeometry.marginMm).toBeLessThanOrEqual(
      outerMm + 1e-9,
    );
    expect(PlateLineTopOffsetMm(0)).toBeCloseTo(1.6, 9);
  });

  it('moves the bottom edge of the square straight out', () => {
    const [west, east] = BottomEdgeAtOffsetMm('square', 100, 2);

    expect(west[0]).toBeCloseTo(-52, 9);
    expect(west[1]).toBeCloseTo(-52, 9);
    expect(east[0]).toBeCloseTo(52, 9);
    expect(east[1]).toBeCloseTo(-52, 9);
  });

  it('runs a ring line from 6 o clock, counter-clockwise, normals outward', () => {
    const path = BuildPlateLinePath('circle', 100, 0);
    const radius = 50 + PlateLineTopOffsetMm(0);

    expect(path.closed).toBe(true);
    expect(path.lengthMm).toBeCloseTo(2 * Math.PI * radius, 2);
    expect(path.points[0][0]).toBeCloseTo(0, 9);
    expect(path.points[0][1]).toBeCloseTo(-radius, 9);

    // A quarter of the way along: 3 o'clock (east)
    const quarter = PlatePathAt(path, path.lengthMm / 4);

    expect(quarter.point[0]).toBeCloseTo(radius, 3);
    expect(quarter.point[1]).toBeCloseTo(0, 3);
    expect(quarter.normal[0]).toBeCloseTo(1, 6);

    // Negative distances wrap around
    const back = PlatePathAt(path, -path.lengthMm / 4);

    expect(back.point[0]).toBeCloseTo(-radius, 3);
  });

  it('keeps the same normals on the parallel ellipse line', () => {
    const path = BuildPlateLinePath('ellipse', 100, 0);
    const offset = PlateLineTopOffsetMm(0);

    // East end: radius 50 + offset; south end: 37.5 + offset
    const east = PlatePathAt(path, path.lengthMm / 4);

    expect(east.point[0]).toBeCloseTo(50 + offset, 3);
    expect(path.points[0][1]).toBeCloseTo(-(37.5 + offset), 9);
  });

  it('gives one limit per line, at most 2 lines', () => {
    for (const shape of frameShapes) {
      for (const sizeMm of frameSizesMm) {
        const limits = PlateLineLimits(shape, sizeMm);

        expect(limits).toHaveLength(plateGeometry.maxLines[sizeMm]);

        // The outer line is longer on every shape
        if (limits.length === 2) {
          expect(limits[1]).toBeGreaterThanOrEqual(limits[0]);
        }
      }
    }
  });

  it('matches the planned limits', () => {
    const table = Object.fromEntries(
      frameShapes.map((shape) => [
        shape,
        frameSizesMm.map((sizeMm) => PlateLineLimits(shape, sizeMm)),
      ]),
    );

    expect(table).toEqual({
      pentagon: [[15], [23, 25], [31, 33]],
      square: [[25], [37, 41], [50, 53]],
      hexagon: [[12], [18, 20], [25, 27]],
      circle: [[80], [119, 129], [158, 168]],
      ellipse: [[70], [105, 115], [139, 149]],
    });
  });

  it('drops empty lines only at the end', () => {
    expect(NormalizePlateLines(['a', '', ''])).toEqual(['a']);
    expect(NormalizePlateLines(['', 'b'])).toEqual(['', 'b']);
    expect(NormalizePlateLines([' ', ''])).toEqual([' ']);
    expect(NormalizePlateLines([''])).toEqual([]);
  });

  it('finds the first reason text does not fit', () => {
    expect(FindPlateTextProblem('hexagon', 100, [])).toBeNull();
    expect(
      FindPlateTextProblem('hexagon', 100, ['x'.repeat(12), '']),
    ).toBeNull();
    expect(FindPlateTextProblem('hexagon', 100, ['x'.repeat(13)])).toEqual({
      reason: 'tooLong',
      line: 1,
      length: 13,
      limit: 12,
    });
    expect(FindPlateTextProblem('hexagon', 100, ['a', 'b'])).toEqual({
      reason: 'tooManyLines',
      lines: 2,
      limit: 1,
    });
    expect(FindPlateTextProblem('circle', 150, ['ok', 'Bangkok_2026'])).toEqual(
      { reason: 'badCharacter', line: 2, character: '_' },
    );
  });

  it('fits a polygon line inside the plate ends', () => {
    for (const shape of frameShapes.filter((item) => !IsRingPlate(item))) {
      for (const sizeMm of frameSizesMm) {
        PlateLineLimits(shape, sizeMm).forEach((limit, line) => {
          const path = BuildPlateLinePath(shape, sizeMm, line);

          expect(limit * plateFont.advanceMm).toBeLessThanOrEqual(
            path.lengthMm - 2 * plateGeometry.marginMm,
          );
        });
      }
    }
  });
});

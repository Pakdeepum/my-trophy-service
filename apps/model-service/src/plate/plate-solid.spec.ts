import { LoadManifold, PlateLineLimits, IsRingPlate } from '@app/common';
import {
  frameShapes,
  frameSizesMm,
  generationLimits,
  plateGeometry,
  type FrameShape,
  type FrameSizeMm,
} from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import { EncodePlateStl } from './plate-files.js';
import { BuildPlateSolids, CheckPlateText } from './plate-solid.js';

// Sample text repeated to fill a line to its limit
const samples = [
  'Amazing thailand marathon 2026 ',
  '21Km Finisher / 28 Nov 2026 ',
];

/**
 * Lines that fill every line of a shape and size to its limit.
 */
function FullLines(shape: FrameShape, sizeMm: FrameSizeMm): string[] {
  return PlateLineLimits(shape, sizeMm).map((limit, line) =>
    samples[line]
      .repeat(Math.ceil(limit / samples[line].length))
      .slice(0, limit),
  );
}

describe('BuildPlateSolids', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it.each(frameSizesMm)(
    'builds disjoint plate and letters with full lines at %s mm',
    (sizeMm) => {
      for (const shape of frameShapes) {
        const solids = BuildPlateSolids(wasm, {
          shape,
          sizeMm,
          lines: FullLines(shape, sizeMm),
        });
        const plateBox = solids.plate.boundingBox();
        const lettersBox = solids.letters.boundingBox();

        expect(solids.plate.status(), shape).toBe('NoError');
        expect(solids.letters.status(), shape).toBe('NoError');

        // A ring plate has one hole; a polygon plate none
        expect(solids.plate.genus(), shape).toBe(IsRingPlate(shape) ? 1 : 0);
        expect(plateBox.max[2]).toBeCloseTo(plateGeometry.plateMm, 6);
        expect(lettersBox.min[2]).toBeCloseTo(
          plateGeometry.plateMm + generationLimits.partGapMm,
          6,
        );
        expect(lettersBox.max[2] - lettersBox.min[2]).toBeCloseTo(
          plateGeometry.textMm,
          6,
        );

        // Every letter stands on the plate: its footprint is inside the band
        const band = solids.plate.slice(plateGeometry.plateMm / 2);
        const ink = solids.letters.slice(lettersBox.min[2] + 0.3);
        const outside = ink.subtract(band);

        expect(outside.area(), shape).toBeLessThan(1e-4);
        outside.delete();
        ink.delete();
        band.delete();
        solids.plate.delete();
        solids.letters.delete();
      }
    },
    120_000,
  );

  it('centers ring text at 6 o clock', () => {
    const solids = BuildPlateSolids(wasm, {
      shape: 'circle',
      sizeMm: 100,
      lines: ['HOH'],
    });
    const box = solids.letters.boundingBox();

    // Symmetric text, so its ink is centered on the bottom of the ring
    expect((box.min[0] + box.max[0]) / 2).toBeCloseTo(0, 2);
    expect(box.max[1]).toBeLessThan(-40);
    solids.plate.delete();
    solids.letters.delete();
  });

  it('puts polygon text on the bottom edge, line 1 inside line 2', () => {
    const solids = BuildPlateSolids(wasm, {
      shape: 'square',
      sizeMm: 150,
      lines: ['HHH', 'ggg'],
    });
    const box = solids.letters.boundingBox();

    // Ink from the line 1 cap top (75 + 1.6) to the line 2 descender bottom
    // (75 + 14.1)
    expect(box.max[1]).toBeCloseTo(-76.6, 1);
    expect(box.min[1]).toBeCloseTo(-89.1, 1);
    solids.plate.delete();
    solids.letters.delete();
  });

  it('writes the plate and the letters as two shells of one STL', () => {
    const solids = BuildPlateSolids(wasm, {
      shape: 'hexagon',
      sizeMm: 100,
      lines: ['21Km'],
    });
    const stl = EncodePlateStl(solids);
    const triangles = new DataView(stl.buffer).getUint32(80, true);

    expect(triangles).toBe(solids.plate.numTri() + solids.letters.numTri());
    solids.plate.delete();
    solids.letters.delete();
  });

  it('rejects text the plate cannot hold', () => {
    const [limit] = PlateLineLimits('hexagon', 100);

    expect(() =>
      CheckPlateText({
        shape: 'hexagon',
        sizeMm: 100,
        lines: ['x'.repeat(limit + 1)],
      }),
    ).toThrow();
    expect(() =>
      CheckPlateText({
        shape: 'hexagon',
        sizeMm: 100,
        lines: ['x'.repeat(limit)],
      }),
    ).not.toThrow();
    expect(() =>
      CheckPlateText({ shape: 'square', sizeMm: 100, lines: ['a', 'b'] }),
    ).toThrow();
    expect(() =>
      CheckPlateText({ shape: 'square', sizeMm: 150, lines: ['', '  '] }),
    ).toThrow();
    expect(() =>
      CheckPlateText({ shape: 'square', sizeMm: 150, lines: ['วิ่ง'] }),
    ).toThrow();
    expect(() =>
      CheckPlateText({ shape: 'square', sizeMm: 150, lines: ['', 'Finisher'] }),
    ).not.toThrow();
  });
});

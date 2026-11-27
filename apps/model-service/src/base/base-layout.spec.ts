import {
  BuildFrameOutlineMm,
  BuildOutlineHalfPlanes,
  IsInsideOutline,
} from '@app/common';
import { frameShapes, frameSizesMm, magnetGeometry } from '@app/contracts';
import { BuildBaseLayout } from './base-layout.js';

const holeRadiusMm = magnetGeometry.holeDiameterMm / 2;

describe('BuildBaseLayout', () => {
  it('puts the square holes at 0.65 of the way to the edge', () => {
    const { center, holes } = BuildBaseLayout('square', 100);

    expect(center[0]).toBeCloseTo(0, 9);
    expect(center[1]).toBeCloseTo(0, 9);
    expect(holes[0][0]).toBeCloseTo(0, 9);
    expect(holes[0][1]).toBeCloseTo(32.5, 9);
    expect(holes[1][0]).toBeCloseTo(-32.5, 9);
    expect(holes[1][1]).toBeCloseTo(-32.5 * Math.tan(Math.PI / 6), 9);
    expect(holes[2][0]).toBeCloseTo(32.5, 9);
    expect(holes[2][1]).toBeCloseTo(holes[1][1], 9);
  });

  it('centers the pentagon on its vertex centroid, below the box center', () => {
    const { center } = BuildBaseLayout('pentagon', 100);

    expect(center[0]).toBeCloseTo(0, 9);
    expect(center[1]).toBeLessThan(-4);
    expect(center[1]).toBeGreaterThan(-6);
  });

  it('keeps every hole well inside the outline and apart, for every shape and size', () => {
    for (const shape of frameShapes) {
      for (const sizeMm of frameSizesMm) {
        const planes = BuildOutlineHalfPlanes(BuildFrameOutlineMm(shape, sizeMm));
        const { holes } = BuildBaseLayout(shape, sizeMm);
        const minEdgeMm = 0.1 * sizeMm;

        expect(holes).toHaveLength(3);

        for (const [x, y] of holes) {
          expect(IsInsideOutline(planes, x, y, -(holeRadiusMm + minEdgeMm))).toBe(
            true,
          );
        }

        for (let a = 0; a < holes.length; a++) {
          for (let b = a + 1; b < holes.length; b++) {
            const spacing = Math.hypot(
              holes[a][0] - holes[b][0],
              holes[a][1] - holes[b][1],
            );

            expect(spacing).toBeGreaterThan(0.4 * sizeMm);
          }
        }
      }
    }
  });

  it('scales with the size', () => {
    const small = BuildBaseLayout('hexagon', 100);
    const large = BuildBaseLayout('hexagon', 200);

    small.holes.forEach(([x, y], index) => {
      expect(large.holes[index][0]).toBeCloseTo(x * 2, 9);
      expect(large.holes[index][1]).toBeCloseTo(y * 2, 9);
    });
  });
});

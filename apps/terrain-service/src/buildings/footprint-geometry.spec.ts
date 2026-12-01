import {
  BuildOutlineHalfPlanes,
  BuildUnitFrameOutline,
  IsInsideOutline,
  type PlanePoint,
} from '@app/common';
import { frameShapes } from '@app/contracts';
import {
  ClipRingToConvex,
  ConvexHull,
  HullMinWidth,
  OrientRing,
  PointInRing,
  RingArea,
} from './footprint-geometry.js';

const squarePlanes = BuildOutlineHalfPlanes(
  BuildUnitFrameOutline('square').map(([x, y]): PlanePoint => [
    x * 100,
    y * 100,
  ]),
);

/**
 * Axis-aligned rectangle ring, counter-clockwise.
 */
function Rect(x0: number, y0: number, x1: number, y1: number): PlanePoint[] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}

describe('RingArea and OrientRing', () => {
  it('gives a positive area for counter-clockwise rings', () => {
    const ring = Rect(0, 0, 4, 3);

    expect(RingArea(ring)).toBe(12);
    expect(RingArea(ring.slice().reverse())).toBe(-12);
    expect(RingArea(OrientRing(ring.slice().reverse(), true))).toBe(12);
    expect(RingArea(OrientRing(ring, false))).toBe(-12);
  });
});

describe('PointInRing', () => {
  it('finds inside and outside points', () => {
    const ring = Rect(0, 0, 10, 10);

    expect(PointInRing([5, 5], ring)).toBe(true);
    expect(PointInRing([15, 5], ring)).toBe(false);
  });
});

describe('ClipRingToConvex', () => {
  it('keeps a ring fully inside', () => {
    const ring = Rect(-10, -10, 10, 10);

    expect(RingArea(ClipRingToConvex(ring, squarePlanes))).toBeCloseTo(400, 9);
  });

  it('cuts a ring that straddles the edge to the exact area', () => {
    const ring = Rect(40, -5, 60, 5);
    const clipped = ClipRingToConvex(ring, squarePlanes);

    expect(RingArea(clipped)).toBeCloseTo(100, 9);
    expect(Math.max(...clipped.map((point) => point[0]))).toBeCloseTo(50, 9);
  });

  it('returns nothing for a ring outside', () => {
    expect(ClipRingToConvex(Rect(60, 60, 70, 70), squarePlanes)).toEqual([]);
  });

  it.each(frameShapes)(
    'keeps clipped points inside the %s outline',
    (shape) => {
      const planes = BuildOutlineHalfPlanes(
        BuildUnitFrameOutline(shape).map(([x, y]): PlanePoint => [
          x * 100,
          y * 100,
        ]),
      );
      const clipped = ClipRingToConvex(Rect(-80, -80, 80, 80), planes);

      expect(clipped.length).toBeGreaterThanOrEqual(3);

      for (const [x, y] of clipped) {
        expect(IsInsideOutline(planes, x, y, 1e-6)).toBe(true);
      }
    },
  );
});

describe('ConvexHull and HullMinWidth', () => {
  it('measures the short side of a rectangle', () => {
    const hull = ConvexHull([...Rect(0, 0, 10, 3), [5, 1]]);

    expect(hull).toHaveLength(4);
    expect(HullMinWidth(hull)).toBeCloseTo(3, 9);
  });

  it('measures a rotated thin rectangle', () => {
    const angle = Math.PI / 6;
    const rotated = Rect(0, 0, 20, 2).map(([x, y]): PlanePoint => [
      x * Math.cos(angle) - y * Math.sin(angle),
      x * Math.sin(angle) + y * Math.cos(angle),
    ]);

    expect(HullMinWidth(ConvexHull(rotated))).toBeCloseTo(2, 9);
  });

  it('gives 0 for degenerate input', () => {
    expect(
      HullMinWidth(
        ConvexHull([
          [0, 0],
          [1, 1],
        ]),
      ),
    ).toBe(0);
  });
});

import type { PlanePoint } from '@app/common';
import {
  MinWidthAxis,
  RingCentroid,
  StretchToMinWidth,
} from './footprint-enlarge.js';
import { RingArea } from './footprint-geometry.js';

/**
 * Counter-clockwise rectangle `width` x `height` centered at (x, y).
 */
function Rectangle(
  x: number,
  y: number,
  width: number,
  height: number,
): PlanePoint[] {
  return [
    [x - width / 2, y - height / 2],
    [x + width / 2, y - height / 2],
    [x + width / 2, y + height / 2],
    [x - width / 2, y + height / 2],
  ];
}

describe('RingCentroid', () => {
  it('is the center of a rectangle', () => {
    const [x, y] = RingCentroid(Rectangle(3, -2, 4, 1));

    expect(x).toBeCloseTo(3, 9);
    expect(y).toBeCloseTo(-2, 9);
  });
});

describe('MinWidthAxis', () => {
  it('finds the short side and the axis across it', () => {
    const axis = MinWidthAxis(Rectangle(0, 0, 6, 1));

    expect(axis.width).toBeCloseTo(1, 9);
    expect(Math.abs(axis.normal[1])).toBeCloseTo(1, 9);
  });
});

describe('StretchToMinWidth', () => {
  it('stretches the short side only, about the centroid', () => {
    const result = StretchToMinWidth(Rectangle(10, 5, 6, 1), 2, 3);
    const xs = result.ring.map((point) => point[0]);
    const ys = result.ring.map((point) => point[1]);

    expect(result.factor).toBeCloseTo(2, 9);
    expect(result.widthMm).toBeCloseTo(2, 9);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(6, 9);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(2, 9);
    expect(RingCentroid(result.ring)[1]).toBeCloseTo(5, 9);
    expect(RingArea(result.ring)).toBeGreaterThan(0);
  });

  it('stops at the largest factor', () => {
    const result = StretchToMinWidth(Rectangle(0, 0, 6, 0.4), 2, 3);

    expect(result.factor).toBe(3);
    expect(result.widthMm).toBeCloseTo(1.2, 9);
  });

  it('keeps a footprint that is already wide enough', () => {
    const ring = Rectangle(0, 0, 3, 2.5);
    const result = StretchToMinWidth(ring, 2, 3);

    expect(result.factor).toBe(1);
    expect(result.ring).toEqual(ring);
  });
});

import type { PlanePoint } from '@app/common';
import { ConvexHull, RingArea } from './footprint-geometry.js';

/**
 * Narrowest direction of a footprint: the hull's minimum width and the unit
 * normal of the hull edge that gives it (the axis to stretch along).
 */
export interface MinWidthAxis {
  width: number;
  normal: PlanePoint;
}

/**
 * A footprint stretched to a target short side (`StretchToMinWidth`).
 */
export interface StretchedFootprint {
  ring: PlanePoint[];
  widthMm: number;
  factor: number;
}

/**
 * Area-weighted centroid of an open ring (the vertex mean for a degenerate
 * ring).
 */
export function RingCentroid(ring: readonly PlanePoint[]): PlanePoint {
  let twiceArea = 0;
  let x = 0;
  let y = 0;

  for (let index = 0; index < ring.length; index++) {
    const [ax, ay] = ring[index];
    const [bx, by] = ring[(index + 1) % ring.length];
    const cross = ax * by - bx * ay;

    twiceArea += cross;
    x += (ax + bx) * cross;
    y += (ay + by) * cross;
  }

  if (Math.abs(twiceArea) < 1e-12) {
    const count = Math.max(1, ring.length);

    return [
      ring.reduce((sum, point) => sum + point[0], 0) / count,
      ring.reduce((sum, point) => sum + point[1], 0) / count,
    ];
  }

  return [x / (3 * twiceArea), y / (3 * twiceArea)];
}

/**
 * Minimum width of a footprint's convex hull and the axis across it: for
 * each hull edge, the farthest hull point from its line; the edge with the
 * smallest such distance gives the width, and its normal the axis. Width 0
 * and the x axis for fewer than 3 hull points.
 */
export function MinWidthAxis(ring: readonly PlanePoint[]): MinWidthAxis {
  const hull = ConvexHull(ring);
  let best: MinWidthAxis = { width: 0, normal: [1, 0] };

  if (hull.length < 3) {
    return best;
  }

  best = { width: Infinity, normal: [1, 0] };

  for (let index = 0; index < hull.length; index++) {
    const [ax, ay] = hull[index];
    const [bx, by] = hull[(index + 1) % hull.length];
    const length = Math.hypot(bx - ax, by - ay);

    if (length === 0) {
      continue;
    }

    const normal: PlanePoint = [-(by - ay) / length, (bx - ax) / length];
    let farthest = 0;

    for (const [px, py] of hull) {
      farthest = Math.max(
        farthest,
        Math.abs((px - ax) * normal[0] + (py - ay) * normal[1]),
      );
    }

    if (farthest < best.width) {
      best = { width: farthest, normal };
    }
  }

  return best;
}

/**
 * Stretch a footprint across its narrowest direction, about its centroid,
 * until its short side is `targetWidthMm`, by at most `maxFactor`. The long
 * side keeps its length. A footprint already that wide is returned as it is
 * (factor 1). Counter-clockwise in, counter-clockwise out.
 */
export function StretchToMinWidth(
  ring: readonly PlanePoint[],
  targetWidthMm: number,
  maxFactor: number,
): StretchedFootprint {
  const axis = MinWidthAxis(ring);

  if (axis.width <= 0 || axis.width >= targetWidthMm) {
    return { ring: ring.slice(), widthMm: axis.width, factor: 1 };
  }

  const factor = Math.min(maxFactor, targetWidthMm / axis.width);
  const [cx, cy] = RingCentroid(ring);
  const [nx, ny] = axis.normal;
  const stretched = ring.map(([x, y]): PlanePoint => {
    const along = (x - cx) * nx + (y - cy) * ny;
    const extra = along * (factor - 1);

    return [x + extra * nx, y + extra * ny];
  });

  return {
    ring: RingArea(stretched) < 0 ? stretched.reverse() : stretched,
    widthMm: axis.width * factor,
    factor,
  };
}

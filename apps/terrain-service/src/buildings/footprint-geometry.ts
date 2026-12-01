import type { HalfPlane, PlanePoint } from '@app/common';

/**
 * Signed area of an open ring (shoelace). Positive when counter-clockwise.
 */
export function RingArea(ring: readonly PlanePoint[]): number {
  let twiceArea = 0;

  for (let index = 0; index < ring.length; index++) {
    const [x1, y1] = ring[index];
    const [x2, y2] = ring[(index + 1) % ring.length];

    twiceArea += x1 * y2 - x2 * y1;
  }

  return twiceArea / 2;
}

/**
 * Drop the closing point of a GeoJSON-style ring (first === last).
 */
export function OpenRing<T extends PlanePoint>(ring: readonly T[]): T[] {
  const last = ring.length - 1;

  if (
    last > 0 &&
    ring[0][0] === ring[last][0] &&
    ring[0][1] === ring[last][1]
  ) {
    return ring.slice(0, last);
  }

  return ring.slice();
}

/**
 * Remove consecutive duplicate points of an open ring (including last -> first).
 */
export function RemoveDuplicatePoints(
  ring: readonly PlanePoint[],
  epsilon = 1e-9,
): PlanePoint[] {
  const result: PlanePoint[] = [];

  for (const point of ring) {
    const previous = result[result.length - 1];

    if (
      !previous ||
      Math.abs(previous[0] - point[0]) > epsilon ||
      Math.abs(previous[1] - point[1]) > epsilon
    ) {
      result.push(point);
    }
  }

  while (result.length > 1) {
    const first = result[0];
    const last = result[result.length - 1];

    if (
      Math.abs(first[0] - last[0]) > epsilon ||
      Math.abs(first[1] - last[1]) > epsilon
    ) {
      break;
    }

    result.pop();
  }

  return result;
}

/**
 * Ring with the wanted orientation (counter-clockwise when `counterClockwise`).
 */
export function OrientRing<T extends PlanePoint>(
  ring: readonly T[],
  counterClockwise: boolean,
): T[] {
  const isCounterClockwise = RingArea(ring) > 0;

  return isCounterClockwise === counterClockwise
    ? ring.slice()
    : ring.slice().reverse();
}

/**
 * True when a point is inside an open ring (ray casting; edges count either way).
 */
export function PointInRing(
  point: PlanePoint,
  ring: readonly PlanePoint[],
): boolean {
  const [x, y] = point;
  let inside = false;

  for (
    let index = 0, previous = ring.length - 1;
    index < ring.length;
    previous = index++
  ) {
    const [xi, yi] = ring[index];
    const [xj, yj] = ring[previous];
    const crosses =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;

    if (crosses) {
      inside = !inside;
    }
  }

  return inside;
}

/**
 * Clip an open ring to a convex outline (Sutherland-Hodgman, one pass per edge).
 * Points inside satisfy nx*x + ny*y <= offset. Orientation is kept.
 * A concave ring can come back with zero-area bridges along the outline edge.
 */
export function ClipRingToConvex(
  ring: readonly PlanePoint[],
  planes: readonly HalfPlane[],
): PlanePoint[] {
  let output: PlanePoint[] = ring.slice();

  for (const plane of planes) {
    if (output.length === 0) {
      break;
    }

    const input = output;
    const Side = (point: PlanePoint): number =>
      plane.nx * point[0] + plane.ny * point[1] - plane.offset;

    output = [];

    for (let index = 0; index < input.length; index++) {
      const current = input[index];
      const previous = input[(index + input.length - 1) % input.length];
      const currentSide = Side(current);
      const previousSide = Side(previous);

      // Edge crosses the line: add the crossing point
      if (currentSide <= 0 !== previousSide <= 0) {
        const t = previousSide / (previousSide - currentSide);

        output.push([
          previous[0] + t * (current[0] - previous[0]),
          previous[1] + t * (current[1] - previous[1]),
        ]);
      }

      if (currentSide <= 0) {
        output.push(current);
      }
    }
  }

  return RemoveDuplicatePoints(output);
}

/**
 * Convex hull of points (monotone chain), counter-clockwise, no repeated point.
 */
export function ConvexHull(points: readonly PlanePoint[]): PlanePoint[] {
  const sorted = points
    .slice()
    .sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));

  if (sorted.length < 3) {
    return sorted;
  }

  const Cross = (o: PlanePoint, a: PlanePoint, b: PlanePoint): number =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: PlanePoint[] = [];
  const upper: PlanePoint[] = [];

  for (const point of sorted) {
    while (
      lower.length >= 2 &&
      Cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0
    ) {
      lower.pop();
    }

    lower.push(point);
  }

  for (let index = sorted.length - 1; index >= 0; index--) {
    const point = sorted[index];

    while (
      upper.length >= 2 &&
      Cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0
    ) {
      upper.pop();
    }

    upper.push(point);
  }

  lower.pop();
  upper.pop();

  return lower.concat(upper);
}

/**
 * Minimum width of a convex hull: for each edge, the farthest hull point from
 * that edge's line; the smallest of these is the width. 0 for fewer than 3 points.
 */
export function HullMinWidth(hull: readonly PlanePoint[]): number {
  if (hull.length < 3) {
    return 0;
  }

  let minWidth = Infinity;

  for (let index = 0; index < hull.length; index++) {
    const [ax, ay] = hull[index];
    const [bx, by] = hull[(index + 1) % hull.length];
    const length = Math.hypot(bx - ax, by - ay);

    if (length === 0) {
      continue;
    }

    let farthest = 0;

    for (const [px, py] of hull) {
      const distance =
        Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / length;

      farthest = Math.max(farthest, distance);
    }

    minWidth = Math.min(minWidth, farthest);
  }

  return Number.isFinite(minWidth) ? minWidth : 0;
}

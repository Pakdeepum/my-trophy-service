import type { HalfPlane, PlanePoint } from '@app/common';

/**
 * Point at a fraction `t` of the way from `a` to `b`.
 */
function Lerp(a: PlanePoint, b: PlanePoint, t: number): PlanePoint {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/**
 * Length of a polyline.
 */
export function PolylineLength(points: readonly PlanePoint[]): number {
  let length = 0;

  for (let index = 1; index < points.length; index++) {
    length += Math.hypot(
      points[index][0] - points[index - 1][0],
      points[index][1] - points[index - 1][1],
    );
  }

  return length;
}

/**
 * Clip a polyline to a convex outline (half-planes, inside when
 * `nx * x + ny * y <= offset`). Each segment keeps the part inside every
 * half-plane; a line that leaves and enters again gives several pieces.
 * Consecutive equal points are dropped; pieces have at least 2 points.
 */
export function ClipPolylineToConvex(
  points: readonly PlanePoint[],
  planes: readonly HalfPlane[],
): PlanePoint[][] {
  const pieces: PlanePoint[][] = [];
  let current: PlanePoint[] = [];

  /**
   * Finish the current piece.
   */
  const Close = () => {
    if (current.length >= 2) {
      pieces.push(current);
    }

    current = [];
  };

  /**
   * Add a point unless it repeats the last one.
   */
  const Add = (point: PlanePoint) => {
    const last = current[current.length - 1];

    if (!last || last[0] !== point[0] || last[1] !== point[1]) {
      current.push(point);
    }
  };

  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1];
    const b = points[index];
    let enter = 0;
    let leave = 1;

    // Parametric clip of the segment against every half-plane
    for (const plane of planes) {
      const along = plane.nx * (b[0] - a[0]) + plane.ny * (b[1] - a[1]);
      const room = plane.offset - (plane.nx * a[0] + plane.ny * a[1]);

      if (along === 0) {
        if (room < 0) {
          enter = 1;
          leave = 0;
          break;
        }

        continue;
      }

      if (along > 0) {
        leave = Math.min(leave, room / along);
      } else {
        enter = Math.max(enter, room / along);
      }
    }

    if (enter > leave) {
      Close();
      continue;
    }

    if (enter > 0 || current.length === 0) {
      Close();
      Add(Lerp(a, b, enter));
    }

    Add(Lerp(a, b, leave));

    if (leave < 1) {
      Close();
    }
  }

  Close();

  return pieces;
}

import {
  BuildFrameOutlineMm,
  BuildOutlineHalfPlanes,
  type HalfPlane,
  type PlanePoint,
} from '@app/common';
import { magnetGeometry, type FrameShape } from '@app/contracts';

/**
 * Where the magnet holes and the base text go, in model mm (the frame
 * outline's frame: centered on its bounding box, x east, y north). The
 * terrain piece and the base both use this, so their holes always line up.
 * - `center`: the outline's vertex centroid; the text is centered on it.
 * - `holes`: hole centers, in `magnetGeometry.holeAnglesDeg` order.
 */
export interface BaseLayout {
  center: PlanePoint;
  holes: PlanePoint[];
}

/**
 * Distance from a point inside a convex outline to the outline along a unit
 * direction (the nearest edge the ray leaves through).
 */
function RayToOutline(
  planes: HalfPlane[],
  origin: PlanePoint,
  direction: PlanePoint,
): number {
  let distance = Number.POSITIVE_INFINITY;

  for (const plane of planes) {
    const along = plane.nx * direction[0] + plane.ny * direction[1];

    if (along <= 1e-12) {
      continue;
    }

    const room = plane.offset - (plane.nx * origin[0] + plane.ny * origin[1]);

    distance = Math.min(distance, room / along);
  }

  return distance;
}

/**
 * Magnet hole and text layout of a frame shape and size.
 * - Center: the average of the outline vertices ((0, 0) for every shape but
 *   the point-up pentagon, whose bounding box sits off its center).
 * - Holes: one ray per angle from the center; each hole sits at
 *   `ringRatio` of the distance to the outline along its ray, so the holes
 *   follow the shape (a 4:3 ring on the ellipse).
 */
export function BuildBaseLayout(
  shape: FrameShape,
  sizeMm: number,
): BaseLayout {
  const outline = BuildFrameOutlineMm(shape, sizeMm);
  const planes = BuildOutlineHalfPlanes(outline);
  const center: PlanePoint = [
    outline.reduce((sum, point) => sum + point[0], 0) / outline.length,
    outline.reduce((sum, point) => sum + point[1], 0) / outline.length,
  ];
  const holes = magnetGeometry.holeAnglesDeg.map((degrees): PlanePoint => {
    const radians = (degrees * Math.PI) / 180;
    const direction: PlanePoint = [Math.cos(radians), Math.sin(radians)];
    const reach =
      RayToOutline(planes, center, direction) * magnetGeometry.ringRatio;

    return [
      center[0] + direction[0] * reach,
      center[1] + direction[1] * reach,
    ];
  });

  return { center, holes };
}

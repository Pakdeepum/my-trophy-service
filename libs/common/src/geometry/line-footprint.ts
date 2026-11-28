import {
  generationLimits,
  landCoverGeometry,
  routeGeometry,
} from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import type { PlanePoint } from '../frame-outline.js';
import { RouteCleanupRadii } from './route-footprint.js';
import { WasmScope } from './wasm-scope.js';

/**
 * Counter-clockwise outline of a segment stroke with round ends (a capsule):
 * a half circle around `b`, then a half circle around `a`, `segments` per
 * full circle (the same shape as the hull of two round caps).
 */
export function CapsulePoints(
  a: PlanePoint,
  b: PlanePoint,
  radius: number,
  segments: number,
): PlanePoint[] {
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const half = segments / 2;
  const points: PlanePoint[] = [];

  for (const [center, start] of [
    [b, angle - Math.PI / 2],
    [a, angle + Math.PI / 2],
  ] as const) {
    for (let step = 0; step <= half; step++) {
      const turn = start + (Math.PI * step) / half;

      points.push([
        center[0] + radius * Math.cos(turn),
        center[1] + radius * Math.sin(turn),
      ]);
    }
  }

  return points;
}

/**
 * One line to stroke: its points (mm) and printed width.
 */
export interface StrokeLine {
  points: PlanePoint[];
  widthMm: number;
}

/**
 * 2D footprint of stroked lines (mm), or null when nothing printable is
 * left. Returns a live CrossSection the caller must delete.
 * 1. Stroke: one capsule per segment at the line's width, all unioned in one
 *    pass (Positive fill rule).
 * 2. Closing (grow then shrink by half the minimum feature): fills gaps
 *    narrower than 0.8 mm, e.g. between the two halves of a dual carriageway.
 * 3. Clip to the outline.
 * 4. Opening (shrink then grow) at the cleanup radius of a line
 *    `cleanupWidthMm` wide (the narrowest width the caller prints): removes
 *    slivers the clip leaves along the frame edge.
 * 5. Simplify.
 */
export function BuildLineFootprint(
  wasm: ManifoldToplevel,
  lines: StrokeLine[],
  outlineMm: PlanePoint[],
  cleanupWidthMm: number,
): CrossSection | null {
  const capsules: PlanePoint[][] = [];

  for (const line of lines) {
    for (let index = 1; index < line.points.length; index++) {
      capsules.push(
        CapsulePoints(
          line.points[index - 1],
          line.points[index],
          line.widthMm / 2,
          routeGeometry.circleSegments,
        ),
      );
    }
  }

  if (capsules.length === 0) {
    return null;
  }

  const scope = new WasmScope();
  const segments = routeGeometry.circleSegments;
  const closeRadius = generationLimits.minFeatureMm / 2;
  const { openRadius } = RouteCleanupRadii(cleanupWidthMm);

  try {
    const stroke = scope.Track(
      wasm.CrossSection.ofPolygons(capsules, 'Positive'),
    );
    const grown = scope.Track(stroke.offset(closeRadius, 'Round', 2, segments));
    const closed = scope.Track(
      grown.offset(-closeRadius, 'Round', 2, segments),
    );
    const outline = scope.Track(wasm.CrossSection.ofPolygons([outlineMm]));
    const clipped = scope.Track(closed.intersect(outline));
    const shrunk = scope.Track(
      clipped.offset(-openRadius, 'Round', 2, segments),
    );
    const opened = scope.Track(shrunk.offset(openRadius, 'Round', 2, segments));
    const footprint = scope.Track(
      opened.simplify(landCoverGeometry.regionSimplifyMm),
    );

    if (footprint.isEmpty() || footprint.area() <= 0) {
      return null;
    }

    return scope.Release(footprint);
  } finally {
    scope.Dispose();
  }
}

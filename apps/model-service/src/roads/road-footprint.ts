import type { PlanePoint } from '@app/common';
import {
  generationLimits,
  landCoverGeometry,
  roadLimits,
  routeGeometry,
} from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import { WasmScope } from '../manifold/wasm-scope.js';
import { RouteCleanupRadii } from '../route/route-footprint.js';
import type { RoadMm } from './road-layer-reader.js';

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
 * 2D footprint of the roads (mm), or null when nothing printable is left.
 * Returns a live CrossSection the caller must delete.
 * 1. Stroke: one capsule per segment at the width of the road class, all
 *    unioned in one pass (Positive fill rule).
 * 2. Closing (grow then shrink by half the minimum feature): fills gaps
 *    narrower than 0.8 mm, e.g. between the two halves of a dual carriageway.
 * 3. Clip to the outline.
 * 4. Opening (shrink then grow) at the cleanup radius of the narrowest road:
 *    removes slivers the clip leaves along the frame edge.
 * 5. Simplify.
 */
export function BuildRoadFootprint(
  wasm: ManifoldToplevel,
  roads: RoadMm[],
  outlineMm: PlanePoint[],
): CrossSection | null {
  const capsules: PlanePoint[][] = [];

  for (const road of roads) {
    const radius = roadLimits.widthMm[road.roadClass] / 2;

    for (let index = 1; index < road.points.length; index++) {
      capsules.push(
        CapsulePoints(
          road.points[index - 1],
          road.points[index],
          radius,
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
  const { openRadius } = RouteCleanupRadii(
    Math.min(...Object.values(roadLimits.widthMm)),
  );

  try {
    const stroke = scope.Track(wasm.CrossSection.ofPolygons(capsules, 'Positive'));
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

import type { PlanePoint } from '@app/common';
import {
  generationLimits,
  landCoverGeometry,
  roadLimits,
  routeGeometry,
  waterwayLimits,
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

/**
 * 2D footprint of the roads (mm) at the width of each road class
 * (`BuildLineFootprint`), or null when nothing printable is left. Bridges
 * are in it too. Returns a live CrossSection the caller must delete.
 */
export function BuildRoadFootprint(
  wasm: ManifoldToplevel,
  roads: RoadMm[],
  outlineMm: PlanePoint[],
): CrossSection | null {
  return BuildLineFootprint(
    wasm,
    roads.map((road) => ({
      points: road.points,
      widthMm: roadLimits.widthMm[road.roadClass],
    })),
    outlineMm,
    Math.min(...Object.values(roadLimits.widthMm)),
  );
}

/**
 * A polyline lengthened by `lengthMm` at both ends, along its first and last
 * segments.
 */
export function ExtendLineEnds(
  points: readonly PlanePoint[],
  lengthMm: number,
): PlanePoint[] {
  /**
   * `from` moved `lengthMm` further along the direction from `toward` to it.
   */
  const Push = (from: PlanePoint, toward: PlanePoint): PlanePoint => {
    const dx = from[0] - toward[0];
    const dy = from[1] - toward[1];
    const length = Math.hypot(dx, dy);

    return length === 0
      ? from
      : [from[0] + (dx / length) * lengthMm, from[1] + (dy / length) * lengthMm];
  };
  const last = points.length - 1;

  return [
    Push(points[0], points[1]),
    ...points.slice(1, last),
    Push(points[last], points[last - 1]),
  ];
}

/**
 * 2D footprint of the road bridges (mm), or null when there is none. Each
 * bridge is lengthened by `waterwayLimits.bridgeExtendMm` at both ends, so
 * its deck reaches over the water edge. Returns a live CrossSection the
 * caller must delete.
 */
export function BuildBridgeFootprint(
  wasm: ManifoldToplevel,
  roads: RoadMm[],
  outlineMm: PlanePoint[],
): CrossSection | null {
  const bridges = roads.filter((road) => road.bridge);

  if (bridges.length === 0) {
    return null;
  }

  return BuildLineFootprint(
    wasm,
    bridges.map((road) => ({
      points: ExtendLineEnds(road.points, waterwayLimits.bridgeExtendMm),
      widthMm: roadLimits.widthMm[road.roadClass],
    })),
    outlineMm,
    Math.min(...Object.values(roadLimits.widthMm)),
  );
}

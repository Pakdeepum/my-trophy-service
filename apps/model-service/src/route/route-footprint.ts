import type { PlanePoint } from '@app/common';
import { generationLimits, routeGeometry } from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import { WasmScope } from '../manifold/wasm-scope.js';

const footprintSimplifyMm = 0.005;

/**
 * Counter-clockwise polygon approximating a circle.
 */
export function CirclePoints(
  center: PlanePoint,
  radius: number,
  segments: number,
): PlanePoint[] {
  const points: PlanePoint[] = [];

  for (let index = 0; index < segments; index++) {
    const angle = (2 * Math.PI * index) / segments;

    points.push([
      center[0] + radius * Math.cos(angle),
      center[1] + radius * Math.sin(angle),
    ]);
  }

  return points;
}

/**
 * 2D footprint of the route ribbon (mm), or null when nothing printable is left.
 * Returns a live CrossSection the caller must delete.
 * 1. Stroke: hull of the round caps of each segment, all unioned.
 * 2. Closing (grow then shrink by half the minimum feature): fills gaps and
 *    holes narrower than the minimum feature, e.g. between out-and-back passes.
 * 3. Clip to the outline plus a small overshoot (trimmed flush later).
 * 4. Opening (shrink then grow): removes necks and slivers narrower than the
 *    minimum feature, e.g. where the ribbon grazes the frame edge.
 */
export function BuildRouteFootprint(
  wasm: ManifoldToplevel,
  pathMm: PlanePoint[],
  outlineMm: PlanePoint[],
  widthMm: number,
): CrossSection | null {
  if (pathMm.length === 0) {
    return null;
  }

  const scope = new WasmScope();
  const radius = widthMm / 2;
  const segments = routeGeometry.circleSegments;
  const featureRadius = generationLimits.minFeatureMm / 2;

  try {
    let stroke: CrossSection;

    if (pathMm.length === 1) {
      stroke = scope.Track(
        wasm.CrossSection.ofPolygons([
          CirclePoints(pathMm[0], radius, segments),
        ]),
      );
    } else {
      const caps: CrossSection[] = [];

      for (let index = 1; index < pathMm.length; index++) {
        caps.push(
          scope.Track(
            wasm.CrossSection.hull([
              CirclePoints(pathMm[index - 1], radius, segments),
              CirclePoints(pathMm[index], radius, segments),
            ]),
          ),
        );
      }

      stroke = scope.Track(wasm.CrossSection.union(caps));

      for (const cap of caps) {
        scope.Free(cap);
      }
    }

    const grown = scope.Track(
      stroke.offset(featureRadius, 'Round', 2, segments),
    );
    const closed = scope.Track(
      grown.offset(-featureRadius, 'Round', 2, segments),
    );
    const outline = scope.Track(wasm.CrossSection.ofPolygons([outlineMm]));
    const clip = scope.Track(
      outline.offset(routeGeometry.edgeOvershootMm, 'Miter', 2),
    );
    const clipped = scope.Track(closed.intersect(clip));
    const shrunk = scope.Track(
      clipped.offset(-featureRadius, 'Round', 2, segments),
    );
    const opened = scope.Track(
      shrunk.offset(featureRadius, 'Round', 2, segments),
    );
    const footprint = scope.Track(opened.simplify(footprintSimplifyMm));

    if (footprint.isEmpty() || footprint.area() <= 0) {
      return null;
    }

    return scope.Release(footprint);
  } finally {
    scope.Dispose();
  }
}

import { BuildLineFootprint, type PlanePoint } from '@app/common';
import { roadLimits, waterwayLimits } from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import type { RoadMm } from './road-layer-reader.js';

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
      : [
          from[0] + (dx / length) * lengthMm,
          from[1] + (dy / length) * lengthMm,
        ];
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

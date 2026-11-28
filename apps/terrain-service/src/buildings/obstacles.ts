import {
  BuildLineFootprint,
  BuildRouteFootprint,
  WasmScope,
  type PlanePoint,
} from '@app/common';
import {
  roadLimits,
  routeGeometry,
  waterwayLimits,
  type BuildingLayerArea,
  type StoredOsmData,
} from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import { SelectRoadPieces } from '../roads/road-layer.js';
import {
  SelectWaterAreas,
  SelectWaterwayPieces,
} from '../waterways/waterway-layer.js';
import {
  RoadClassesFor,
  WaterAreaTypesFor,
  WaterwayClassesFor,
} from './overpass-query.js';

/**
 * What the buildings must stay clear of, in mm at print scale (centered on
 * the area center, like the model): the route at its width plus
 * `routeClearanceMm`, and the roads while `withRoads`.
 */
export interface BuildingObstacleInput {
  area: BuildingLayerArea;
  osm: StoredOsmData;
  outlineMm: PlanePoint[];
  routeMm: PlanePoint[];
  routeWidthMm: number;
  routeClearanceMm: number;
  withRoads: boolean;
}

/**
 * Local meters to mm at print scale.
 */
function ToMm(points: readonly PlanePoint[], mmPerMeter: number): PlanePoint[] {
  return points.map(([x, y]): PlanePoint => [x * mmPerMeter, y * mmPerMeter]);
}

/**
 * The fixed region landmarks and city blocks may not overlap (null when
 * there is none):
 * - the route footprint (the same `BuildRouteFootprint` as the model, at
 *   the project's width) grown by `routeClearanceMm`
 * - the road footprint while roads are on (the road layer's pieces and
 *   widths)
 * - the waterway lines and the OSM water areas (the waterway layer's pieces)
 * The same OSM answer feeds the road and waterway layers, so the model sees
 * the same roads and water. WorldCover water is not known here.
 * Returns a live CrossSection the caller must delete.
 */
export function BuildBuildingObstacles(
  wasm: ManifoldToplevel,
  input: BuildingObstacleInput,
): CrossSection | null {
  const { area, osm, outlineMm } = input;
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const segments = routeGeometry.circleSegments;
  const scope = new WasmScope();

  try {
    const parts: CrossSection[] = [];
    const route = BuildRouteFootprint(
      wasm,
      input.routeMm,
      outlineMm,
      input.routeWidthMm,
    );

    if (route) {
      scope.Track(route);
      parts.push(
        scope.Track(route.offset(input.routeClearanceMm, 'Round', 2, segments)),
      );
    }

    if (input.withRoads) {
      const roads = SelectRoadPieces(area, osm, RoadClassesFor(area)).pieces;
      const footprint = BuildLineFootprint(
        wasm,
        roads.map((piece) => ({
          points: ToMm(piece.points, mmPerMeter),
          widthMm: roadLimits.widthMm[piece.source.roadClass],
        })),
        outlineMm,
        Math.min(...Object.values(roadLimits.widthMm)),
      );

      if (footprint) {
        parts.push(scope.Track(footprint));
      }
    }

    const waterways = SelectWaterwayPieces(
      area,
      osm,
      WaterwayClassesFor(area),
    ).pieces;
    const waterwayFootprint = BuildLineFootprint(
      wasm,
      waterways.map((piece) => ({
        points: ToMm(piece.points, mmPerMeter),
        widthMm: waterwayLimits.widthMm[piece.source.waterwayClass],
      })),
      outlineMm,
      Math.min(...Object.values(waterwayLimits.widthMm)),
    );

    if (waterwayFootprint) {
      parts.push(scope.Track(waterwayFootprint));
    }

    const waterRings = SelectWaterAreas(
      area,
      osm,
      WaterAreaTypesFor(area),
    ).areas.flatMap((water) =>
      water.rings.map((ring) => ToMm(ring, mmPerMeter)),
    );

    if (waterRings.length > 0) {
      parts.push(
        scope.Track(wasm.CrossSection.ofPolygons(waterRings, 'Positive')),
      );
    }

    if (parts.length === 0) {
      return null;
    }

    return scope.Release(
      parts.length === 1
        ? parts[0]
        : scope.Track(wasm.CrossSection.union(parts)),
    );
  } finally {
    scope.Dispose();
  }
}

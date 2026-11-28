import { createHash } from 'node:crypto';
import {
  BuildOutlineHalfPlanes,
  BuildUnitFrameOutline,
  LocalMetersToLonLat,
  SimplifyDouglasPeucker,
  ToLocalMeters,
  type HalfPlane,
  type PlanePoint,
} from '@app/common';
import {
  waterwayClasses,
  waterwayLimits,
  type BuildingLayerArea,
  type LonLat,
  type OsmWaterArea,
  type OsmWaterway,
  type StoredOsmData,
  type WaterAreaFeature,
  type WaterAreaType,
  type WaterwayClass,
  type WaterwayFeature,
  type WaterwayLayer,
} from '@app/contracts';
import {
  ClipRingToConvex,
  OpenRing,
  OrientRing,
  RemoveDuplicatePoints,
  RingArea,
} from '../buildings/footprint-geometry.js';
import {
  ClipPolylineToConvex,
  PolylineLength,
} from '../roads/road-geometry.js';

/**
 * Format version of a stored waterway layer. Bump when the output changes
 * for the same OSM data.
 * 2: water areas (Polygon features) and named streams.
 */
export const waterwayLayerVersion = 2;

/**
 * Attribution stored in every layer (ODbL).
 */
export const waterwayAttribution =
  'Waterway data © OpenStreetMap contributors (ODbL)';

const coordinateDecimals = 7;

/**
 * A printable waterway piece in local meters (inside the outline).
 */
export interface WaterwayPiece {
  source: OsmWaterway;
  points: PlanePoint[];
  lengthMm: number;
}

/**
 * A printable water area in local meters (inside the outline): outer ring
 * counter-clockwise, holes clockwise, open rings.
 */
export interface WaterAreaPiece {
  source: OsmWaterArea;
  rings: PlanePoint[][];
  areaMm2: number;
  vertexCount: number;
}

/**
 * Input of `BuildWaterwayLayer`: the area, the OSM data (null when nothing
 * was asked for, so nothing was downloaded), and the waterway classes and
 * water area types to keep.
 */
export interface WaterwayLayerInput {
  layerId: string;
  area: BuildingLayerArea;
  osm: StoredOsmData | null;
  waterwayClasses: WaterwayClass[];
  waterAreaTypes: WaterAreaType[];
}

/**
 * Deterministic layer id from the area, the OSM fetch, the classes, the
 * area types and the limits. The same inputs reuse the stored layer file.
 */
export function ComputeWaterwayLayerId(
  area: BuildingLayerArea,
  osm: Pick<StoredOsmData, 'queryId' | 'fetchedAt'> | null,
  classes: readonly WaterwayClass[],
  types: readonly WaterAreaType[],
): string {
  const canonical = JSON.stringify([
    waterwayLayerVersion,
    osm?.queryId ?? null,
    osm?.fetchedAt ?? null,
    classes,
    types,
    area.centerLat.toFixed(7),
    area.centerLon.toFixed(7),
    area.sizeMeters,
    area.shape,
    area.sizeMm,
    waterwayLimits,
  ]);

  return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
}

/**
 * Round a coordinate to 7 decimals (about 1 cm).
 */
function RoundLonLat([lon, lat]: LonLat): LonLat {
  const factor = 10 ** coordinateDecimals;

  return [Math.round(lon * factor) / factor, Math.round(lat * factor) / factor];
}

/**
 * Half-planes of the frame outline in local meters.
 */
function OutlinePlanes(area: BuildingLayerArea): HalfPlane[] {
  return BuildOutlineHalfPlanes(
    BuildUnitFrameOutline(area.shape).map(([x, y]): PlanePoint => [
      x * area.sizeMeters,
      y * area.sizeMeters,
    ]),
  );
}

/**
 * Pick the printable waterway pieces of an area, in local meters:
 * 1. keep the waterways of the asked classes
 * 2. simplify (`simplifyMm` at print scale) and project to local meters
 * 3. clip to the frame outline; drop pieces shorter than `minLengthMm`
 * 4. keep rivers first (then the longest) up to `maxTotalVertices`
 */
export function SelectWaterwayPieces(
  area: BuildingLayerArea,
  osm: StoredOsmData,
  classes: readonly WaterwayClass[],
): {
  pieces: WaterwayPiece[];
  droppedShortCount: number;
  droppedLimitCount: number;
} {
  const origin: LonLat = [area.centerLon, area.centerLat];
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const toleranceMeters = waterwayLimits.simplifyMm / mmPerMeter;
  const planes = OutlinePlanes(area);
  const wanted = new Set<WaterwayClass>(classes);
  const candidates: WaterwayPiece[] = [];
  let droppedShortCount = 0;

  for (const waterway of osm.waterways) {
    if (!wanted.has(waterway.waterwayClass)) {
      continue;
    }

    const local = ToLocalMeters(
      SimplifyDouglasPeucker(waterway.coordinates, toleranceMeters),
      origin,
    );

    for (const piece of ClipPolylineToConvex(local, planes)) {
      const lengthMm = PolylineLength(piece) * mmPerMeter;

      if (lengthMm < waterwayLimits.minLengthMm) {
        droppedShortCount++;
      } else {
        candidates.push({ source: waterway, points: piece, lengthMm });
      }
    }
  }

  // Rivers first, then the longest; the id breaks ties
  const Rank = (waterwayClass: WaterwayClass) =>
    waterwayClasses.indexOf(waterwayClass);

  candidates.sort(
    (a, b) =>
      Rank(a.source.waterwayClass) - Rank(b.source.waterwayClass) ||
      b.lengthMm - a.lengthMm ||
      a.source.osmId.localeCompare(b.source.osmId),
  );

  const pieces: WaterwayPiece[] = [];
  let vertexCount = 0;

  for (const candidate of candidates) {
    if (
      vertexCount + candidate.points.length >
      waterwayLimits.maxTotalVertices
    ) {
      break;
    }

    pieces.push(candidate);
    vertexCount += candidate.points.length;
  }

  return {
    pieces,
    droppedShortCount,
    droppedLimitCount: candidates.length - pieces.length,
  };
}

/**
 * One closed [lon, lat] ring to an open local ring: simplify, project, clip
 * to the outline. Empty when nothing is left inside.
 */
function PrepareAreaRing(
  ring: LonLat[],
  origin: LonLat,
  toleranceMeters: number,
  planes: HalfPlane[],
): PlanePoint[] {
  const simplified = SimplifyDouglasPeucker(ring, toleranceMeters);
  const local = RemoveDuplicatePoints(
    OpenRing(ToLocalMeters(simplified, origin)),
  );

  if (local.length < 3) {
    return [];
  }

  const clipped = ClipRingToConvex(local, planes);

  return clipped.length >= 3 && RingArea(clipped) !== 0 ? clipped : [];
}

/**
 * Pick the printable water areas of an area, in local meters:
 * 1. keep the areas of the asked types
 * 2. simplify each ring (`areaSimplifyMm` at print scale), project, clip to
 *    the frame outline
 * 3. fill holes smaller than `minAreaMm2`; drop areas smaller than it
 * 4. keep the largest first up to `maxAreaVertices`
 */
export function SelectWaterAreas(
  area: BuildingLayerArea,
  osm: StoredOsmData,
  types: readonly WaterAreaType[],
): {
  areas: WaterAreaPiece[];
  droppedSmallCount: number;
  droppedLimitCount: number;
} {
  const origin: LonLat = [area.centerLon, area.centerLat];
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const toleranceMeters = waterwayLimits.areaSimplifyMm / mmPerMeter;
  const planes = OutlinePlanes(area);
  const wanted = new Set<WaterAreaType>(types);
  const AreaMm2 = (ring: PlanePoint[]) =>
    Math.abs(RingArea(ring)) * mmPerMeter ** 2;
  const candidates: WaterAreaPiece[] = [];
  let droppedSmallCount = 0;

  for (const water of osm.waterAreas) {
    if (!wanted.has(water.waterType)) {
      continue;
    }

    const [outerRing, ...holeRings] = water.rings;
    const outer = PrepareAreaRing(outerRing, origin, toleranceMeters, planes);

    // Outside the outline
    if (outer.length === 0) {
      continue;
    }

    const holes: PlanePoint[][] = [];
    let areaMm2 = AreaMm2(outer);

    for (const holeRing of holeRings) {
      const hole = PrepareAreaRing(holeRing, origin, toleranceMeters, planes);

      if (hole.length > 0 && AreaMm2(hole) >= waterwayLimits.minAreaMm2) {
        holes.push(OrientRing(hole, false));
        areaMm2 -= AreaMm2(hole);
      }
    }

    if (areaMm2 < waterwayLimits.minAreaMm2) {
      droppedSmallCount++;
      continue;
    }

    const rings = [OrientRing(outer, true), ...holes];

    candidates.push({
      source: water,
      rings,
      areaMm2,
      vertexCount: rings.reduce((sum, ring) => sum + ring.length, 0),
    });
  }

  // The largest first; the id breaks ties
  candidates.sort(
    (a, b) =>
      b.areaMm2 - a.areaMm2 || a.source.osmId.localeCompare(b.source.osmId),
  );

  const areas: WaterAreaPiece[] = [];
  let vertexCount = 0;

  for (const candidate of candidates) {
    if (vertexCount + candidate.vertexCount > waterwayLimits.maxAreaVertices) {
      break;
    }

    areas.push(candidate);
    vertexCount += candidate.vertexCount;
  }

  return {
    areas,
    droppedSmallCount,
    droppedLimitCount: candidates.length - areas.length,
  };
}

/**
 * Build the printable waterway layer for an area: the line pieces
 * (`SelectWaterwayPieces`), then the water areas (`SelectWaterAreas`), back
 * to lon/lat with 7 decimals. Without OSM data the layer is empty.
 */
export function BuildWaterwayLayer(input: WaterwayLayerInput): WaterwayLayer {
  const { area, osm } = input;
  const origin: LonLat = [area.centerLon, area.centerLat];
  const selection = osm
    ? SelectWaterwayPieces(area, osm, input.waterwayClasses)
    : { pieces: [], droppedShortCount: 0, droppedLimitCount: 0 };
  const areaSelection = osm
    ? SelectWaterAreas(area, osm, input.waterAreaTypes)
    : { areas: [], droppedSmallCount: 0, droppedLimitCount: 0 };
  const ToLonLat = (point: PlanePoint) =>
    RoundLonLat(LocalMetersToLonLat(point, origin));
  const lines: WaterwayFeature[] = selection.pieces.map((piece) => ({
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: piece.points.map(ToLonLat),
    },
    properties: {
      osmId: piece.source.osmId,
      waterwayClass: piece.source.waterwayClass,
    },
  }));
  const areas: WaterAreaFeature[] = areaSelection.areas.map((piece) => ({
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: piece.rings.map((ring) => {
        const closed = ring.map(ToLonLat);

        closed.push(closed[0]);

        return closed;
      }),
    },
    properties: {
      osmId: piece.source.osmId,
      waterType: piece.source.waterType,
    },
  }));
  const features = [...lines, ...areas];

  return {
    type: 'FeatureCollection',
    features,
    meta: {
      version: waterwayLayerVersion,
      layerId: input.layerId,
      fetchedAt: osm?.fetchedAt ?? null,
      area: {
        centerLat: area.centerLat,
        centerLon: area.centerLon,
        sizeMeters: area.sizeMeters,
        shape: area.shape,
        sizeMm: area.sizeMm,
      },
      waterwayClasses: [...input.waterwayClasses],
      waterAreaTypes: [...input.waterAreaTypes],
      keptCount: features.length,
      areaCount: areas.length,
      droppedShortCount: selection.droppedShortCount,
      droppedSmallCount: areaSelection.droppedSmallCount,
      droppedLimitCount:
        selection.droppedLimitCount + areaSelection.droppedLimitCount,
      attribution: waterwayAttribution,
    },
  };
}

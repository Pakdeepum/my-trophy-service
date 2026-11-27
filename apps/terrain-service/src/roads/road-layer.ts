import { createHash } from 'node:crypto';
import {
  BuildOutlineHalfPlanes,
  BuildUnitFrameOutline,
  LocalMetersToLonLat,
  SimplifyDouglasPeucker,
  ToLocalMeters,
  type PlanePoint,
} from '@app/common';
import {
  roadClasses,
  roadLimits,
  type BuildingLayerArea,
  type LonLat,
  type MinorRoadStatus,
  type OsmRoad,
  type RoadClass,
  type RoadFeature,
  type RoadLayer,
  type StoredOsmData,
} from '@app/contracts';
import { RingArea } from '../buildings/footprint-geometry.js';
import { ClipPolylineToConvex, PolylineLength } from './road-geometry.js';

/**
 * Format version of a stored road layer. Bump when the output changes for
 * the same OSM data.
 * 2: minor roads and the density guard (`minorRoads`, `minorCoverage`).
 * 3: `bridge` on every feature; roads in a tunnel are left out.
 */
export const roadLayerVersion = 3;

/**
 * Attribution stored in every layer (ODbL).
 */
export const roadAttribution = 'Road data © OpenStreetMap contributors (ODbL)';

const coordinateDecimals = 7;

/**
 * A printable road piece in local meters (inside the outline).
 */
export interface RoadPiece {
  source: OsmRoad;
  points: PlanePoint[];
  lengthMm: number;
}

/**
 * Result of `SelectRoadPieces`: the kept pieces (most important first) and
 * the facts for the layer meta.
 */
export interface RoadSelection {
  pieces: RoadPiece[];
  minorRoads: MinorRoadStatus;
  minorCoverage: number;
  droppedShortCount: number;
  droppedLimitCount: number;
}

/**
 * Input of `BuildRoadLayer`: the area, the OSM data and the classes to keep.
 */
export interface RoadLayerInput {
  layerId: string;
  area: BuildingLayerArea;
  osm: StoredOsmData;
  roadClasses: RoadClass[];
}

/**
 * Deterministic layer id from the area, the OSM fetch, the classes and the
 * limits. The same inputs reuse the stored layer file.
 */
export function ComputeRoadLayerId(
  area: BuildingLayerArea,
  osm: Pick<StoredOsmData, 'queryId' | 'fetchedAt'>,
  classes: readonly RoadClass[],
): string {
  const canonical = JSON.stringify([
    roadLayerVersion,
    osm.queryId,
    osm.fetchedAt,
    classes,
    area.centerLat.toFixed(7),
    area.centerLon.toFixed(7),
    area.sizeMeters,
    area.shape,
    area.sizeMm,
    roadLimits,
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
 * True for a minor road class (`roadLimits.minorClasses`).
 */
function IsMinorClass(roadClass: RoadClass): boolean {
  const minor: readonly RoadClass[] = roadLimits.minorClasses;

  return minor.includes(roadClass);
}

/**
 * Pick the printable road pieces of an area, in local meters:
 * 1. keep the roads of the asked classes
 * 2. simplify (`simplifyMm` at print scale) and project to local meters
 * 3. clip to the frame outline; drop pieces shorter than `minLengthMm`
 * 4. density guard: when the minor pieces (length x width) would cover more
 *    than `minorMaxCoverage` of the outline, drop all of them
 * 5. keep the most important classes first (then the longest), up to
 *    `maxTotalVertices`
 */
export function SelectRoadPieces(
  area: BuildingLayerArea,
  osm: StoredOsmData,
  classes: readonly RoadClass[],
): RoadSelection {
  const origin: LonLat = [area.centerLon, area.centerLat];
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const toleranceMeters = roadLimits.simplifyMm / mmPerMeter;
  const unitOutline = BuildUnitFrameOutline(area.shape);
  const planes = BuildOutlineHalfPlanes(
    unitOutline.map(
      ([x, y]): PlanePoint => [x * area.sizeMeters, y * area.sizeMeters],
    ),
  );
  const outlineAreaMm2 = Math.abs(RingArea(unitOutline)) * area.sizeMm ** 2;
  const wanted = new Set<RoadClass>(classes);
  let candidates: RoadPiece[] = [];
  let droppedShortCount = 0;

  for (const road of osm.roads) {
    if (!wanted.has(road.roadClass)) {
      continue;
    }

    const local = ToLocalMeters(
      SimplifyDouglasPeucker(road.coordinates, toleranceMeters),
      origin,
    );

    for (const piece of ClipPolylineToConvex(local, planes)) {
      const lengthMm = PolylineLength(piece) * mmPerMeter;

      if (lengthMm < roadLimits.minLengthMm) {
        droppedShortCount++;
      } else {
        candidates.push({ source: road, points: piece, lengthMm });
      }
    }
  }

  // Density guard: the share of the outline the minor pieces would cover
  const asksMinor = classes.some(IsMinorClass);
  let minorCoveredMm2 = 0;

  for (const candidate of candidates) {
    if (IsMinorClass(candidate.source.roadClass)) {
      minorCoveredMm2 +=
        candidate.lengthMm * roadLimits.widthMm[candidate.source.roadClass];
    }
  }

  const minorCoverage = outlineAreaMm2 > 0 ? minorCoveredMm2 / outlineAreaMm2 : 0;
  let minorRoads: MinorRoadStatus = asksMinor ? 'included' : 'tooCoarse';

  if (asksMinor && minorCoverage > roadLimits.minorMaxCoverage) {
    minorRoads = 'tooDense';
    candidates = candidates.filter(
      (candidate) => !IsMinorClass(candidate.source.roadClass),
    );
  }

  // Most important class first, then the longest; the id breaks ties
  const Rank = (roadClass: RoadClass) => roadClasses.indexOf(roadClass);

  candidates.sort(
    (a, b) =>
      Rank(a.source.roadClass) - Rank(b.source.roadClass) ||
      b.lengthMm - a.lengthMm ||
      a.source.osmId.localeCompare(b.source.osmId),
  );

  const pieces: RoadPiece[] = [];
  let vertexCount = 0;

  for (const candidate of candidates) {
    if (vertexCount + candidate.points.length > roadLimits.maxTotalVertices) {
      break;
    }

    pieces.push(candidate);
    vertexCount += candidate.points.length;
  }

  return {
    pieces,
    minorRoads,
    minorCoverage,
    droppedShortCount,
    droppedLimitCount: candidates.length - pieces.length,
  };
}

/**
 * Build the printable road layer for an area (`SelectRoadPieces`, then back
 * to lon/lat with 7 decimals). Each piece keeps its way's `bridge` flag.
 */
export function BuildRoadLayer(input: RoadLayerInput): RoadLayer {
  const { area, osm } = input;
  const origin: LonLat = [area.centerLon, area.centerLat];
  const selection = SelectRoadPieces(area, osm, input.roadClasses);
  const features: RoadFeature[] = selection.pieces.map((piece) => ({
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: piece.points.map((point) =>
        RoundLonLat(LocalMetersToLonLat(point, origin)),
      ),
    },
    properties: {
      osmId: piece.source.osmId,
      roadClass: piece.source.roadClass,
      bridge: piece.source.bridge,
    },
  }));

  return {
    type: 'FeatureCollection',
    features,
    meta: {
      version: roadLayerVersion,
      layerId: input.layerId,
      fetchedAt: osm.fetchedAt,
      area: {
        centerLat: area.centerLat,
        centerLon: area.centerLon,
        sizeMeters: area.sizeMeters,
        shape: area.shape,
        sizeMm: area.sizeMm,
      },
      roadClasses: [...input.roadClasses],
      minorRoads: selection.minorRoads,
      minorCoverage: Number(selection.minorCoverage.toFixed(4)),
      keptCount: features.length,
      droppedShortCount: selection.droppedShortCount,
      droppedLimitCount: selection.droppedLimitCount,
      attribution: roadAttribution,
    },
  };
}

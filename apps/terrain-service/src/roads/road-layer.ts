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
  type OsmRoad,
  type RoadClass,
  type RoadFeature,
  type RoadLayer,
  type StoredOsmData,
} from '@app/contracts';
import { ClipPolylineToConvex, PolylineLength } from './road-geometry.js';

/**
 * Format version of a stored road layer. Bump when the output changes for
 * the same OSM data.
 */
export const roadLayerVersion = 1;

/**
 * Attribution stored in every layer (ODbL).
 */
export const roadAttribution = 'Road data © OpenStreetMap contributors (ODbL)';

const coordinateDecimals = 7;

/**
 * A printable road piece in local meters, before the cap.
 */
interface RoadCandidate {
  source: OsmRoad;
  points: PlanePoint[];
  lengthMm: number;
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
 * Build the printable road layer for an area:
 * 1. keep the roads of the asked classes
 * 2. simplify (`simplifyMm` at print scale) and project to local meters
 * 3. clip to the frame outline; drop pieces shorter than `minLengthMm`
 * 4. keep the most important classes first (then the longest), up to
 *    `maxTotalVertices`
 */
export function BuildRoadLayer(input: RoadLayerInput): RoadLayer {
  const { area, osm } = input;
  const origin: LonLat = [area.centerLon, area.centerLat];
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const toleranceMeters = roadLimits.simplifyMm / mmPerMeter;
  const planes = BuildOutlineHalfPlanes(
    BuildUnitFrameOutline(area.shape).map(
      ([x, y]): PlanePoint => [x * area.sizeMeters, y * area.sizeMeters],
    ),
  );
  const wanted = new Set<RoadClass>(input.roadClasses);
  const candidates: RoadCandidate[] = [];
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

  // Most important class first, then the longest; the id breaks ties
  const Rank = (roadClass: RoadClass) => roadClasses.indexOf(roadClass);

  candidates.sort(
    (a, b) =>
      Rank(a.source.roadClass) - Rank(b.source.roadClass) ||
      b.lengthMm - a.lengthMm ||
      a.source.osmId.localeCompare(b.source.osmId),
  );

  const kept: RoadCandidate[] = [];
  let vertexCount = 0;

  for (const candidate of candidates) {
    if (vertexCount + candidate.points.length > roadLimits.maxTotalVertices) {
      break;
    }

    kept.push(candidate);
    vertexCount += candidate.points.length;
  }

  const features: RoadFeature[] = kept.map((candidate) => ({
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: candidate.points.map((point) =>
        RoundLonLat(LocalMetersToLonLat(point, origin)),
      ),
    },
    properties: {
      osmId: candidate.source.osmId,
      roadClass: candidate.source.roadClass,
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
      keptCount: kept.length,
      droppedShortCount,
      droppedLimitCount: candidates.length - kept.length,
      attribution: roadAttribution,
    },
  };
}

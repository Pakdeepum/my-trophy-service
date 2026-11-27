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
  buildingLimits,
  type BuildingFeature,
  type BuildingLayer,
  type BuildingLayerArea,
  type BuildingSkipReason,
  type LonLat,
  type OsmBuilding,
  type StoredOsmBuildings,
} from '@app/contracts';
import {
  ClipRingToConvex,
  ConvexHull,
  HullMinWidth,
  OpenRing,
  OrientRing,
  RemoveDuplicatePoints,
  RingArea,
} from './footprint-geometry.js';

/**
 * Format version of a stored building layer. Bump when the output changes for
 * the same OSM data.
 */
export const buildingLayerVersion = 1;

/**
 * Attribution stored in every layer (ODbL requires it wherever the data is shown).
 */
export const buildingAttribution =
  'Building data © OpenStreetMap contributors (ODbL)';

const coordinateDecimals = 7;

/**
 * A printable building in local meters, before the cap and the lon/lat output.
 */
interface BuildingCandidate {
  source: OsmBuilding;
  rings: PlanePoint[][];
  areaMm2: number;
  vertexCount: number;
}

/**
 * Input of `BuildBuildingLayer`: the area, and the OSM data or why there is none.
 */
export interface BuildingLayerInput {
  layerId: string;
  area: BuildingLayerArea;
  osm: StoredOsmBuildings | null;
  skippedReason: BuildingSkipReason | null;
}

/**
 * Footprint size at print scale: area in mm² and hull minimum width in mm.
 */
interface FootprintSize {
  areaMm2: number;
  widthMm: number;
}

/**
 * Deterministic layer id from the area, the OSM fetch and the limits.
 * The same inputs reuse the stored layer file.
 */
export function ComputeBuildingLayerId(
  area: BuildingLayerArea,
  osm: Pick<StoredOsmBuildings, 'queryId' | 'fetchedAt'> | null,
  skippedReason: BuildingSkipReason | null,
): string {
  const canonical = JSON.stringify([
    buildingLayerVersion,
    osm?.queryId ?? null,
    osm?.fetchedAt ?? null,
    skippedReason,
    area.centerLat.toFixed(7),
    area.centerLon.toFixed(7),
    area.sizeMeters,
    area.shape,
    area.sizeMm,
    buildingLimits,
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
 * Area and width of a ring at print scale.
 */
function MeasureRing(ring: PlanePoint[], mmPerMeter: number): FootprintSize {
  return {
    areaMm2: Math.abs(RingArea(ring)) * mmPerMeter ** 2,
    widthMm: HullMinWidth(ConvexHull(ring)) * mmPerMeter,
  };
}

/**
 * True when a footprint (or hole) is big enough to print.
 */
function IsPrintable(size: FootprintSize): boolean {
  return (
    size.areaMm2 >= buildingLimits.minAreaMm2 &&
    size.widthMm >= buildingLimits.minWidthMm
  );
}

/**
 * One closed [lon, lat] ring to an open local ring: simplify, project, clip to
 * the outline. Empty when nothing is left inside.
 */
function PrepareRing(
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
 * Turn one OSM building into a printable candidate. Returns 'outside' when no
 * part is inside the outline and 'small' when it is too small to print.
 * Holes too small to print are filled.
 */
function ToCandidate(
  building: OsmBuilding,
  origin: LonLat,
  toleranceMeters: number,
  planes: HalfPlane[],
  mmPerMeter: number,
): BuildingCandidate | 'outside' | 'small' {
  const [outerRing, ...holeRings] = building.rings;
  const outer = PrepareRing(outerRing, origin, toleranceMeters, planes);

  if (outer.length === 0) {
    return 'outside';
  }

  const outerSize = MeasureRing(outer, mmPerMeter);
  const holes: PlanePoint[][] = [];
  let holeAreaMm2 = 0;

  for (const holeRing of holeRings) {
    const hole = PrepareRing(holeRing, origin, toleranceMeters, planes);

    if (hole.length === 0) {
      continue;
    }

    const holeSize = MeasureRing(hole, mmPerMeter);

    if (IsPrintable(holeSize)) {
      holes.push(OrientRing(hole, false));
      holeAreaMm2 += holeSize.areaMm2;
    }
  }

  const areaMm2 = outerSize.areaMm2 - holeAreaMm2;

  if (!IsPrintable({ areaMm2, widthMm: outerSize.widthMm })) {
    return 'small';
  }

  const rings = [OrientRing(outer, true), ...holes];

  return {
    source: building,
    rings,
    areaMm2,
    vertexCount: rings.reduce((sum, ring) => sum + ring.length, 0),
  };
}

/**
 * Local rings back to closed, rounded [lon, lat] rings.
 */
function ToFeature(
  candidate: BuildingCandidate,
  origin: LonLat,
): BuildingFeature {
  const coordinates = candidate.rings.map((ring) => {
    const lonLat = ring.map((point) =>
      RoundLonLat(LocalMetersToLonLat(point, origin)),
    );

    lonLat.push(lonLat[0]);

    return lonLat;
  });

  return {
    type: 'Feature',
    geometry: { type: 'Polygon', coordinates },
    properties: {
      osmId: candidate.source.osmId,
      heightM: candidate.source.heightM,
      heightSource: candidate.source.heightSource,
    },
  };
}

/**
 * Build the printable building layer for an area:
 * 1. simplify each ring (`simplifyMm` at print scale) and project to local meters
 * 2. clip to the frame outline (same outline as the map and the mesh)
 * 3. drop footprints narrower than `minWidthMm` or smaller than `minAreaMm2`; fill such holes
 * 4. keep the largest first, up to `maxBuildings` and `maxTotalVertices`
 */
export function BuildBuildingLayer(input: BuildingLayerInput): BuildingLayer {
  const { area, osm } = input;
  const origin: LonLat = [area.centerLon, area.centerLat];
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const toleranceMeters = buildingLimits.simplifyMm / mmPerMeter;
  const planes = BuildOutlineHalfPlanes(
    BuildUnitFrameOutline(area.shape).map(
      ([x, y]): PlanePoint => [x * area.sizeMeters, y * area.sizeMeters],
    ),
  );
  const candidates: BuildingCandidate[] = [];
  let droppedSmallCount = 0;

  for (const building of osm?.buildings ?? []) {
    const result = ToCandidate(
      building,
      origin,
      toleranceMeters,
      planes,
      mmPerMeter,
    );

    if (result === 'small') {
      droppedSmallCount++;
    } else if (result !== 'outside') {
      candidates.push(result);
    }
  }

  // Largest first; the id breaks ties so the order is the same every time
  candidates.sort(
    (a, b) =>
      b.areaMm2 - a.areaMm2 || a.source.osmId.localeCompare(b.source.osmId),
  );

  const kept: BuildingCandidate[] = [];
  let vertexCount = 0;

  for (const candidate of candidates) {
    if (
      kept.length >= buildingLimits.maxBuildings ||
      vertexCount + candidate.vertexCount > buildingLimits.maxTotalVertices
    ) {
      break;
    }

    kept.push(candidate);
    vertexCount += candidate.vertexCount;
  }

  return {
    type: 'FeatureCollection',
    features: kept.map((candidate) => ToFeature(candidate, origin)),
    meta: {
      version: buildingLayerVersion,
      layerId: input.layerId,
      fetchedAt: osm?.fetchedAt ?? null,
      area: {
        centerLat: area.centerLat,
        centerLon: area.centerLon,
        sizeMeters: area.sizeMeters,
        shape: area.shape,
        sizeMm: area.sizeMm,
      },
      keptCount: kept.length,
      droppedSmallCount,
      droppedLimitCount: candidates.length - kept.length,
      skippedReason: input.skippedReason,
      attribution: buildingAttribution,
    },
  };
}

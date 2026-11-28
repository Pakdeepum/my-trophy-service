import { createHash } from 'node:crypto';
import {
  BuildFrameOutlineMm,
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
  landmarkLimits,
  type BuildingFeature,
  type BuildingLayer,
  type BuildingLayerArea,
  type BuildingMode,
  type BuildingSkipReason,
  type LandmarkFameSource,
  type LonLat,
  type OsmBuilding,
  type StoredOsmData,
} from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import { RingCentroid } from './footprint-enlarge.js';
import {
  ClipRingToConvex,
  ConvexHull,
  HullMinWidth,
  OpenRing,
  OrientRing,
  RemoveDuplicatePoints,
  RingArea,
} from './footprint-geometry.js';
import { LandmarkPlacer } from './landmark-placement.js';
import {
  AssignFame,
  LandmarkScore,
  NameOf,
  PassFame,
  WikidataIdsOf,
  type FamePlaceMm,
  type LandmarkCandidate,
} from './landmark-score.js';
import { BuildLandmarkObstacles } from './obstacles.js';

/**
 * Format version of a stored building layer. Bump when the output changes for
 * the same OSM data.
 * 2: building modes (landmarks, city blocks), `kind` on every feature.
 */
export const buildingLayerVersion = 2;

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
 * What the landmarks mode needs besides the OSM data: the manifold-3d
 * module, the route (mm, as the model projects it) and its printed width,
 * whether the roads print, the candidates (`PrepareLandmarkCandidates`),
 * their sitelink counts and where those came from.
 */
export interface LandmarkContext {
  wasm: ManifoldToplevel;
  routeMm: PlanePoint[];
  routeWidthMm: number;
  withRoads: boolean;
  candidates: LandmarkCandidate[];
  sitelinks: ReadonlyMap<string, number>;
  fame: LandmarkFameSource;
}

/**
 * Input of `BuildBuildingLayer`: the area, the mode, and the OSM data or why
 * there is none. `landmarks` is required in landmarks mode with OSM data.
 */
export interface BuildingLayerInput {
  layerId: string;
  area: BuildingLayerArea;
  mode: BuildingMode;
  osm: StoredOsmData | null;
  skippedReason: BuildingSkipReason | null;
  landmarks: LandmarkContext | null;
}

/**
 * The landmark inputs that change a layer: the route file and width, the
 * roads toggle, the fame source and the sitelink counts used.
 */
export interface LandmarkLayerKey {
  routePath: string;
  routePointCount: number;
  routeWidthMm: number;
  withRoads: boolean;
  fame: LandmarkFameSource;
  sitelinks: Array<[string, number]>;
}

/**
 * Footprint size at print scale: area in mm² and hull minimum width in mm.
 */
interface FootprintSize {
  areaMm2: number;
  widthMm: number;
}

/**
 * Deterministic layer id from the area, the mode, the OSM fetch and the
 * limits, plus the landmark inputs in landmarks mode (`landmarkKey`; null in
 * city blocks mode, which does not depend on them). The same inputs reuse
 * the stored layer file.
 */
export function ComputeBuildingLayerId(
  area: BuildingLayerArea,
  mode: BuildingMode,
  osm: Pick<StoredOsmData, 'queryId' | 'fetchedAt'> | null,
  skippedReason: BuildingSkipReason | null,
  landmarkKey: LandmarkLayerKey | null,
): string {
  const canonical = JSON.stringify([
    buildingLayerVersion,
    mode,
    osm?.queryId ?? null,
    osm?.fetchedAt ?? null,
    skippedReason,
    area.centerLat.toFixed(7),
    area.centerLon.toFixed(7),
    area.sizeMeters,
    area.shape,
    area.sizeMm,
    buildingLimits,
    mode === 'landmarks' ? [landmarkLimits, landmarkKey] : null,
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
      kind: 'building',
    },
  };
}

/**
 * Outline half-planes in local meters.
 */
function LocalOutlinePlanes(area: BuildingLayerArea): HalfPlane[] {
  return BuildOutlineHalfPlanes(
    BuildUnitFrameOutline(area.shape).map(
      ([x, y]): PlanePoint => [x * area.sizeMeters, y * area.sizeMeters],
    ),
  );
}

/**
 * Landmark candidates of an area, in mm at print scale: every building with
 * a part inside the outline (outer ring simplified at `simplifyMm`, clipped,
 * holes filled; small ones too, since landmarks are enlarged), with the
 * fame places assigned (`AssignFame`).
 */
export function PrepareLandmarkCandidates(
  area: BuildingLayerArea,
  osm: StoredOsmData,
): LandmarkCandidate[] {
  const origin: LonLat = [area.centerLon, area.centerLat];
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const toleranceMeters = buildingLimits.simplifyMm / mmPerMeter;
  const planes = LocalOutlinePlanes(area);
  const ToMm = (points: readonly PlanePoint[]) =>
    points.map(([x, y]): PlanePoint => [x * mmPerMeter, y * mmPerMeter]);
  const candidates: LandmarkCandidate[] = [];

  for (const building of osm.buildings) {
    const local = PrepareRing(building.rings[0], origin, toleranceMeters, planes);

    if (local.length === 0) {
      continue;
    }

    const ring = ToMm(OrientRing(local, true));

    candidates.push({
      source: building,
      ring,
      centroid: RingCentroid(ring),
      areaM2: Math.abs(RingArea(local)),
      inherited: [],
      heldPlaces: [],
    });
  }

  const places: FamePlaceMm[] = osm.famePlaces.map((place) => ({
    osmId: place.osmId,
    ring: place.rings
      ? ToMm(OpenRing(ToLocalMeters(place.rings[0], origin)))
      : null,
    point: place.point ? ToMm(ToLocalMeters([place.point], origin))[0] : null,
    tags: place.tags,
  }));

  AssignFame(candidates, places);

  return candidates;
}

/**
 * The Wikidata id shown on a landmark: the one with the most sitelinks.
 */
function MainWikidataId(
  candidate: LandmarkCandidate,
  sitelinks: ReadonlyMap<string, number>,
): string | undefined {
  return WikidataIdsOf(candidate)
    .slice()
    .sort((a, b) => (sitelinks.get(b) ?? 0) - (sitelinks.get(a) ?? 0))[0];
}

/**
 * Landmark features of an area. The candidates are tried by score
 * (`LandmarkScore`), at most `maxCandidates` of them, until `maxLandmarks`
 * are placed (`LandmarkPlacer`) clear of the route, roads (while on) and
 * water (`BuildLandmarkObstacles`). When a building that holds a fame place
 * cannot be placed, the next building of that place gets the fame
 * (`PassFame`) and joins the line at its new score. A cut landmark gives one
 * feature per piece. Returns the features and the counts for the meta.
 */
function BuildLandmarkFeatures(
  area: BuildingLayerArea,
  osm: StoredOsmData,
  context: LandmarkContext,
): { features: BuildingFeature[]; landmarkCount: number; droppedCount: number } {
  const origin: LonLat = [area.centerLon, area.centerLat];
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const outlineMm = BuildFrameOutlineMm(area.shape, area.sizeMm);

  /**
   * A candidate with its current score.
   */
  const Scored = (candidate: LandmarkCandidate) => ({
    candidate,
    score: LandmarkScore(candidate, context.sitelinks),
  });

  /**
   * Higher score first; the id breaks ties.
   */
  const Compare = (
    a: ReturnType<typeof Scored>,
    b: ReturnType<typeof Scored>,
  ) =>
    b.score - a.score ||
    a.candidate.source.osmId.localeCompare(b.candidate.source.osmId);

  let line = context.candidates.map(Scored).sort(Compare);
  const obstacles = BuildLandmarkObstacles(context.wasm, {
    area,
    osm,
    outlineMm,
    routeMm: context.routeMm,
    routeWidthMm: context.routeWidthMm,
    withRoads: context.withRoads,
  });
  const placer = new LandmarkPlacer(context.wasm, obstacles, outlineMm);
  const tried = new Set<LandmarkCandidate>();
  const placed: Array<{ candidate: LandmarkCandidate; pieces: PlanePoint[][][] }> =
    [];
  let droppedCount = 0;

  try {
    while (
      line.length > 0 &&
      placed.length < landmarkLimits.maxLandmarks &&
      tried.size < landmarkLimits.maxCandidates
    ) {
      const { candidate } = line.shift() as ReturnType<typeof Scored>;

      tried.add(candidate);

      const pieces = placer.TryPlace(candidate.ring);

      if (pieces) {
        placed.push({ candidate, pieces });
        continue;
      }

      droppedCount++;

      // The fame it held goes to the next building of the same place
      const receivers = PassFame(candidate, tried);

      if (receivers.length > 0) {
        line = line
          .filter((item) => !receivers.includes(item.candidate))
          .concat(receivers.map(Scored))
          .sort(Compare);
      }
    }

    const features: BuildingFeature[] = [];

    for (const { candidate, pieces } of placed) {
      const name = NameOf(candidate);
      const wikidata = MainWikidataId(candidate, context.sitelinks);

      for (const rings of pieces) {
        const coordinates = rings.map((ring) => {
          const lonLat = ring.map((point) =>
            RoundLonLat(
              LocalMetersToLonLat(
                [point[0] / mmPerMeter, point[1] / mmPerMeter],
                origin,
              ),
            ),
          );

          lonLat.push(lonLat[0]);

          return lonLat;
        });

        features.push({
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates },
          properties: {
            osmId: candidate.source.osmId,
            heightM: candidate.source.heightM,
            heightSource: candidate.source.heightSource,
            kind: 'landmark',
            ...(name ? { name } : {}),
            ...(wikidata ? { wikidata } : {}),
          },
        });
      }
    }

    return { features, landmarkCount: placed.length, droppedCount };
  } finally {
    placer.Dispose();
    obstacles?.delete();
  }
}

/**
 * The layer meta shared by both modes.
 */
function LayerMeta(
  input: BuildingLayerInput,
  counts: {
    keptCount: number;
    droppedSmallCount: number;
    droppedLimitCount: number;
    landmarkCount: number | null;
  },
): BuildingLayer['meta'] {
  const { area, osm, landmarks } = input;
  const isLandmarks = input.mode === 'landmarks';

  return {
    version: buildingLayerVersion,
    layerId: input.layerId,
    mode: input.mode,
    fetchedAt: osm?.fetchedAt ?? null,
    area: {
      centerLat: area.centerLat,
      centerLon: area.centerLon,
      sizeMeters: area.sizeMeters,
      shape: area.shape,
      sizeMm: area.sizeMm,
    },
    keptCount: counts.keptCount,
    droppedSmallCount: counts.droppedSmallCount,
    droppedLimitCount: counts.droppedLimitCount,
    skippedReason: input.skippedReason,
    routeWidthMm: isLandmarks ? (landmarks?.routeWidthMm ?? null) : null,
    withRoads: isLandmarks ? (landmarks?.withRoads ?? null) : null,
    fame: isLandmarks ? (landmarks?.fame ?? null) : null,
    landmarkCount: isLandmarks ? counts.landmarkCount : null,
    attribution: buildingAttribution,
  };
}

/**
 * Build the printable building layer for an area.
 * - Landmarks mode: `BuildLandmarkFeatures` (empty without OSM data).
 * - City blocks mode (every printable building, as before D5):
 *   1. simplify each ring (`simplifyMm` at print scale) and project to local meters
 *   2. clip to the frame outline (same outline as the map and the mesh)
 *   3. drop footprints narrower than `minWidthMm` or smaller than `minAreaMm2`; fill such holes
 *   4. keep the largest first, up to `maxBuildings` and `maxTotalVertices`
 */
export function BuildBuildingLayer(input: BuildingLayerInput): BuildingLayer {
  const { area, osm } = input;

  if (input.mode === 'landmarks') {
    const result =
      osm && input.landmarks
        ? BuildLandmarkFeatures(area, osm, input.landmarks)
        : { features: [], landmarkCount: 0, droppedCount: 0 };

    return {
      type: 'FeatureCollection',
      features: result.features,
      meta: LayerMeta(input, {
        keptCount: result.features.length,
        droppedSmallCount: 0,
        droppedLimitCount: result.droppedCount,
        landmarkCount: result.landmarkCount,
      }),
    };
  }

  const origin: LonLat = [area.centerLon, area.centerLat];
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const toleranceMeters = buildingLimits.simplifyMm / mmPerMeter;
  const planes = LocalOutlinePlanes(area);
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
    meta: LayerMeta(input, {
      keptCount: kept.length,
      droppedSmallCount,
      droppedLimitCount: candidates.length - kept.length,
      landmarkCount: null,
    }),
  };
}

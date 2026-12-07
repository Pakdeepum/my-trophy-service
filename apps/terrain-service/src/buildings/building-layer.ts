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
  cityBlockLimits,
  landmarkLimits,
  landmarkModelLimits,
  nozzleProfiles,
  type BuildingFeature,
  type BuildingLayer,
  type BuildingLayerArea,
  type BuildingMode,
  type BuildingSkipReason,
  type LandmarkFameSource,
  type LandmarkModelRef,
  type LonLat,
  type NozzleMm,
  type NozzleProfile,
  type StoredOsmData,
} from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import {
  BuildCityBlocks,
  type CityBlock,
  type CityBlockMember,
} from './city-blocks.js';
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
import {
  PlaceLandmarkModels,
  type LandmarkModelInput,
  type PlacedLandmarkModel,
} from './landmark-models.js';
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
import { BuildBuildingObstacles } from './obstacles.js';

/**
 * Format version of a stored building layer. Bump when the output changes for
 * the same OSM data.
 * 2: building modes (landmarks, city blocks), `kind` on every feature.
 * 3: city blocks (merged and enlarged blocks with towers, clear of the
 *    route, roads and water).
 * 4: landmark models (`model` features, `modelCount`), placed first; the
 *    buildings they replace are left out and the others give way.
 * 5: per-project nozzle (`nozzleMm` in the meta): the minimum building size,
 *    the block merge distance, the landmark spacing and the landmark model
 *    size and thin parts follow `nozzleProfiles`.
 * 6: landmark models at most 15 mm tall (was 20), so their scale and
 *    footprint change.
 */
export const buildingLayerVersion = 6;

/**
 * Attribution stored in every layer (ODbL requires it wherever the data is shown).
 */
export const buildingAttribution =
  'Building data © OpenStreetMap contributors (ODbL)';

const coordinateDecimals = 7;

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
 * What the city blocks mode needs besides the OSM data: the manifold-3d
 * module and the route (mm, as the model projects it) with its printed
 * width.
 */
export interface CityBlockContext {
  wasm: ManifoldToplevel;
  routeMm: PlanePoint[];
  routeWidthMm: number;
}

/**
 * Input of `BuildBuildingLayer`: the area, the mode, the nozzle (its
 * `nozzleProfiles` limits), and the OSM data or why there is none. With OSM
 * data, `landmarks` is required in landmarks mode and `cityBlocks` in city
 * blocks mode. `landmarkModels` are the models inside the outline with their
 * STL bytes (`osm` already lacks the buildings they replace,
 * `WithoutReplacedBuildings`).
 */
export interface BuildingLayerInput {
  layerId: string;
  area: BuildingLayerArea;
  mode: BuildingMode;
  nozzleMm: NozzleMm;
  osm: StoredOsmData | null;
  skippedReason: BuildingSkipReason | null;
  landmarks: LandmarkContext | null;
  cityBlocks: CityBlockContext | null;
  landmarkModels: LandmarkModelInput[];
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
 * The city block inputs that change a layer: the route file and width.
 */
export interface CityBlockLayerKey {
  routePath: string;
  routePointCount: number;
  routeWidthMm: number;
}

/**
 * Footprint size at print scale: area in mm² and hull minimum width in mm.
 */
interface FootprintSize {
  areaMm2: number;
  widthMm: number;
}

/**
 * Deterministic layer id from the area, the mode, the nozzle, the OSM fetch
 * and the limits (the nozzle's too), plus the inputs of the mode (`modeKey`:
 * the landmark inputs, or the route of the city blocks; null when skipped)
 * and the landmark models inside the outline (their print fields, in the
 * order they are placed). The same inputs reuse the stored layer file.
 */
export function ComputeBuildingLayerId(
  area: BuildingLayerArea,
  mode: BuildingMode,
  nozzleMm: NozzleMm,
  osm: Pick<StoredOsmData, 'queryId' | 'fetchedAt'> | null,
  skippedReason: BuildingSkipReason | null,
  modeKey: LandmarkLayerKey | CityBlockLayerKey | null,
  landmarkModels: readonly LandmarkModelRef[],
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
    nozzleMm,
    nozzleProfiles[nozzleMm],
    mode === 'landmarks'
      ? [landmarkLimits, modeKey]
      : [cityBlockLimits, modeKey],
    landmarkModels.length > 0
      ? [
          landmarkModelLimits,
          landmarkModels.map((ref) => [
            ref.id,
            ref.storedPath,
            ref.osmId,
            ref.wikidata,
            ref.point,
            ref.rotationDeg,
            ref.createdAt,
          ]),
        ]
      : null,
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
 * True when a footprint (or hole) is big enough to print with the nozzle.
 */
function IsPrintable(size: FootprintSize, profile: NozzleProfile): boolean {
  return (
    size.areaMm2 >= profile.minAreaMm2 && size.widthMm >= profile.minWidthMm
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
 * Local meters to mm at print scale.
 */
function LocalToMm(
  points: readonly PlanePoint[],
  mmPerMeter: number,
): PlanePoint[] {
  return points.map(([x, y]): PlanePoint => [x * mmPerMeter, y * mmPerMeter]);
}

/**
 * Rings in mm at print scale (open) to closed, rounded [lon, lat] rings.
 * Points that round to the same place are merged; a hole left with fewer
 * than 3 points is dropped.
 */
function MmRingsToLonLat(
  rings: PlanePoint[][],
  origin: LonLat,
  mmPerMeter: number,
): LonLat[][] {
  return rings
    .map((ring) => {
      const lonLat: LonLat[] = RemoveDuplicatePoints(
        ring.map((point) =>
          RoundLonLat(
            LocalMetersToLonLat(
              [point[0] / mmPerMeter, point[1] / mmPerMeter],
              origin,
            ),
          ),
        ),
        0,
      );

      lonLat.push(lonLat[0]);

      return lonLat;
    })
    .filter((ring, index) => index === 0 || ring.length >= 4);
}

/**
 * Outline half-planes in local meters.
 */
function LocalOutlinePlanes(area: BuildingLayerArea): HalfPlane[] {
  return BuildOutlineHalfPlanes(
    BuildUnitFrameOutline(area.shape).map(([x, y]): PlanePoint => [
      x * area.sizeMeters,
      y * area.sizeMeters,
    ]),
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
  const ToMm = (points: readonly PlanePoint[]) => LocalToMm(points, mmPerMeter);
  const candidates: LandmarkCandidate[] = [];

  for (const building of osm.buildings) {
    const local = PrepareRing(
      building.rings[0],
      origin,
      toleranceMeters,
      planes,
    );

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
 * The fixed obstacles of a mode (`BuildBuildingObstacles`) together with the
 * landmark models' footprints + `buildingClearanceMm` (null when neither).
 * Returns a live CrossSection the caller must delete.
 */
function WithModelObstacle(
  wasm: ManifoldToplevel,
  obstacles: CrossSection | null,
  modelObstacle: CrossSection | null,
): CrossSection | null {
  if (!obstacles || !modelObstacle) {
    return obstacles ?? (modelObstacle ? modelObstacle.translate(0, 0) : null);
  }

  const union = obstacles.add(modelObstacle);

  obstacles.delete();

  return union;
}

/**
 * Landmark features of an area. The candidates are tried by score
 * (`LandmarkScore`), at most `maxCandidates` of them, until `maxLandmarks`
 * are placed (`LandmarkPlacer`) clear of the route, roads (while on), water
 * (`BuildBuildingObstacles`) and the landmark models (`modelObstacle`),
 * with the nozzle's limits (`profile`). When a building that holds a fame
 * place cannot be placed, the next building of that place gets the fame
 * (`PassFame`) and joins the line at its new score. A cut landmark gives one
 * feature per piece. Returns the features and the counts for the meta.
 */
function BuildLandmarkFeatures(
  area: BuildingLayerArea,
  osm: StoredOsmData,
  context: LandmarkContext,
  modelObstacle: CrossSection | null,
  profile: NozzleProfile,
): {
  features: BuildingFeature[];
  landmarkCount: number;
  droppedCount: number;
} {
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
  const obstacles = WithModelObstacle(
    context.wasm,
    BuildBuildingObstacles(context.wasm, {
      area,
      osm,
      outlineMm,
      routeMm: context.routeMm,
      routeWidthMm: context.routeWidthMm,
      routeClearanceMm: landmarkLimits.routeClearanceMm,
      withRoads: context.withRoads,
    }),
    modelObstacle,
  );
  const placer = new LandmarkPlacer(
    context.wasm,
    obstacles,
    outlineMm,
    profile,
  );
  const tried = new Set<LandmarkCandidate>();
  const placed: Array<{
    candidate: LandmarkCandidate;
    pieces: PlanePoint[][][];
  }> = [];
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
        features.push({
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: MmRingsToLonLat(rings, origin, mmPerMeter),
          },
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
 * City block members of an area, in mm at print scale: every building with
 * a part inside the outline (rings simplified at `simplifyMm`, clipped),
 * small ones too (they can join a block). Holes too small to print with the
 * nozzle (`profile`) are filled.
 */
export function PrepareCityBlockMembers(
  area: BuildingLayerArea,
  osm: StoredOsmData,
  profile: NozzleProfile,
): CityBlockMember[] {
  const origin: LonLat = [area.centerLon, area.centerLat];
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const toleranceMeters = buildingLimits.simplifyMm / mmPerMeter;
  const planes = LocalOutlinePlanes(area);
  const members: CityBlockMember[] = [];

  for (const building of osm.buildings) {
    const [outerRing, ...holeRings] = building.rings;
    const outer = PrepareRing(outerRing, origin, toleranceMeters, planes);

    if (outer.length === 0) {
      continue;
    }

    const rings = [LocalToMm(OrientRing(outer, true), mmPerMeter)];
    let areaMm2 = MeasureRing(outer, mmPerMeter).areaMm2;

    for (const holeRing of holeRings) {
      const hole = PrepareRing(holeRing, origin, toleranceMeters, planes);

      if (hole.length === 0) {
        continue;
      }

      const holeSize = MeasureRing(hole, mmPerMeter);

      if (IsPrintable(holeSize, profile)) {
        rings.push(LocalToMm(OrientRing(hole, false), mmPerMeter));
        areaMm2 -= holeSize.areaMm2;
      }
    }

    members.push({ source: building, rings, areaMm2 });
  }

  return members;
}

/**
 * City block features of an area (`BuildCityBlocks`): the members merged
 * into blocks clear of the route (+ `routeClearanceMm`), the roads (always,
 * so blocks split along the streets), the water and the landmark models
 * (`modelObstacle`), with towers on them, sized for the nozzle (`profile`).
 * Largest first, up to `maxBuildings` features and `maxTotalVertices`.
 * Returns the features and the counts for the meta.
 */
function BuildCityBlockFeatures(
  area: BuildingLayerArea,
  osm: StoredOsmData,
  context: CityBlockContext,
  modelObstacle: CrossSection | null,
  profile: NozzleProfile,
): {
  features: BuildingFeature[];
  blockCount: number;
  towerCount: number;
  droppedSmallCount: number;
  droppedLimitCount: number;
} {
  const origin: LonLat = [area.centerLon, area.centerLat];
  const mmPerMeter = area.sizeMm / area.sizeMeters;
  const outlineMm = BuildFrameOutlineMm(area.shape, area.sizeMm);
  const obstacles = WithModelObstacle(
    context.wasm,
    BuildBuildingObstacles(context.wasm, {
      area,
      osm,
      outlineMm,
      routeMm: context.routeMm,
      routeWidthMm: context.routeWidthMm,
      routeClearanceMm: cityBlockLimits.routeClearanceMm,
      withRoads: true,
    }),
    modelObstacle,
  );

  try {
    const result = BuildCityBlocks(context.wasm, {
      members: PrepareCityBlockMembers(area, osm, profile),
      obstacles,
      outlineMm,
      profile,
    });

    // Largest first; the id and the kind break ties so the order is stable
    const sorted = result.blocks
      .slice()
      .sort(
        (a, b) =>
          b.areaMm2 - a.areaMm2 ||
          a.member.source.osmId.localeCompare(b.member.source.osmId) ||
          a.kind.localeCompare(b.kind),
      );
    const kept: CityBlock[] = [];
    let vertexCount = 0;

    for (const block of sorted) {
      const blockVertices = block.rings.reduce(
        (sum, ring) => sum + ring.length,
        0,
      );

      if (
        kept.length >= buildingLimits.maxBuildings ||
        vertexCount + blockVertices > buildingLimits.maxTotalVertices
      ) {
        break;
      }

      kept.push(block);
      vertexCount += blockVertices;
    }

    return {
      features: kept.map((block) => ({
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: MmRingsToLonLat(block.rings, origin, mmPerMeter),
        },
        properties: {
          osmId: block.member.source.osmId,
          heightM: block.heightM,
          heightSource: block.member.source.heightSource,
          kind: block.kind,
        },
      })),
      blockCount: kept.filter((block) => block.kind === 'block').length,
      towerCount: kept.filter((block) => block.kind === 'tower').length,
      droppedSmallCount: result.droppedSmallCount,
      droppedLimitCount: sorted.length - kept.length,
    };
  } finally {
    obstacles?.delete();
  }
}

/**
 * `model` features of the placed landmark models, one per footprint piece.
 * `heightM` is the printed height on the ground scale (no exaggeration).
 */
function BuildModelFeatures(
  area: BuildingLayerArea,
  placed: readonly PlacedLandmarkModel[],
): BuildingFeature[] {
  const origin: LonLat = [area.centerLon, area.centerLat];
  const mmPerMeter = area.sizeMm / area.sizeMeters;

  return placed.flatMap((model) => {
    const center = RoundLonLat(
      LocalMetersToLonLat(
        [model.centerMm[0] / mmPerMeter, model.centerMm[1] / mmPerMeter],
        origin,
      ),
    );

    return model.pieces.map((rings): BuildingFeature => ({
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: MmRingsToLonLat(rings, origin, mmPerMeter),
      },
      properties: {
        // A model placed on a point has no building id
        osmId: model.ref.osmId ?? `model/${model.ref.id}`,
        heightM: Number((model.heightMm / mmPerMeter).toFixed(2)),
        heightSource: 'model',
        kind: 'model',
        ...(model.ref.wikidata ? { wikidata: model.ref.wikidata } : {}),
        model: {
          id: model.ref.id,
          storedPath: model.ref.storedPath,
          scale: model.scale,
          rotationDeg: model.ref.rotationDeg,
          center,
          heightMm: model.heightMm,
        },
      },
    }));
  });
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
    blockCount: number | null;
    towerCount: number | null;
    modelCount: number;
  },
): BuildingLayer['meta'] {
  const { area, osm, landmarks, cityBlocks } = input;
  const isLandmarks = input.mode === 'landmarks';

  return {
    version: buildingLayerVersion,
    layerId: input.layerId,
    mode: input.mode,
    nozzleMm: input.nozzleMm,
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
    routeWidthMm:
      (isLandmarks ? landmarks?.routeWidthMm : cityBlocks?.routeWidthMm) ??
      null,
    withRoads: isLandmarks ? (landmarks?.withRoads ?? null) : null,
    fame: isLandmarks ? (landmarks?.fame ?? null) : null,
    landmarkCount: isLandmarks ? counts.landmarkCount : null,
    blockCount: isLandmarks ? null : counts.blockCount,
    towerCount: isLandmarks ? null : counts.towerCount,
    modelCount: counts.modelCount,
    attribution: buildingAttribution,
  };
}

/**
 * Build the printable building layer for an area (empty without OSM data).
 * The landmark models are placed first (`PlaceLandmarkModels`, clear of the
 * route); their features come first and the mode's buildings give way to
 * them:
 * - Landmarks mode: `BuildLandmarkFeatures`.
 * - City blocks mode: `BuildCityBlockFeatures`.
 * The models are outside the feature and vertex caps (at most
 * `maxPerLayer`).
 */
export function BuildBuildingLayer(input: BuildingLayerInput): BuildingLayer {
  const { area, osm } = input;
  const profile = nozzleProfiles[input.nozzleMm];
  const context =
    input.mode === 'landmarks' ? input.landmarks : input.cityBlocks;
  const placement =
    osm && context && input.landmarkModels.length > 0
      ? PlaceLandmarkModels(context.wasm, input.landmarkModels, {
          area,
          outlineMm: BuildFrameOutlineMm(area.shape, area.sizeMm),
          routeMm: context.routeMm,
          routeWidthMm: context.routeWidthMm,
          nozzleMm: input.nozzleMm,
        })
      : { placed: [], failedCount: 0, obstacle: null };
  const modelFeatures = BuildModelFeatures(area, placement.placed);

  try {
    if (input.mode === 'landmarks') {
      const result =
        osm && input.landmarks
          ? BuildLandmarkFeatures(
              area,
              osm,
              input.landmarks,
              placement.obstacle,
              profile,
            )
          : { features: [], landmarkCount: 0, droppedCount: 0 };
      const features = [...modelFeatures, ...result.features];

      return {
        type: 'FeatureCollection',
        features,
        meta: LayerMeta(input, {
          keptCount: features.length,
          droppedSmallCount: 0,
          droppedLimitCount: result.droppedCount + placement.failedCount,
          landmarkCount: result.landmarkCount,
          blockCount: null,
          towerCount: null,
          modelCount: placement.placed.length,
        }),
      };
    }

    const result =
      osm && input.cityBlocks
        ? BuildCityBlockFeatures(
            area,
            osm,
            input.cityBlocks,
            placement.obstacle,
            profile,
          )
        : {
            features: [],
            blockCount: 0,
            towerCount: 0,
            droppedSmallCount: 0,
            droppedLimitCount: 0,
          };
    const features = [...modelFeatures, ...result.features];

    return {
      type: 'FeatureCollection',
      features,
      meta: LayerMeta(input, {
        keptCount: features.length,
        droppedSmallCount: result.droppedSmallCount,
        droppedLimitCount: result.droppedLimitCount + placement.failedCount,
        landmarkCount: null,
        blockCount: result.blockCount,
        towerCount: result.towerCount,
        modelCount: placement.placed.length,
      }),
    };
  } finally {
    placement.obstacle?.delete();
  }
}

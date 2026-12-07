import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  BuildFrameOutlineMm,
  CallObjectStorage,
  CountPrintColors,
  CreateRpcError,
  FileClientService,
  FilamentLabel,
  IdDownloadStem,
  IsModelFileKey,
  ModelDownloadName,
  ModelFileDocsType,
  StepTimer,
  StorageService,
  ManifoldService,
  ObjectStorageService,
  WasmScope,
  BuildRouteFootprint,
  IsRouteFileRef,
  PathLengthMm,
  ProjectRouteMm,
  ReadStoredRoute,
} from '@app/common';
import {
  apiErrorCodes,
  buildingGeometry,
  colorLimits,
  colorSlots,
  filamentMaterials,
  frameShapes,
  frameSizesMm,
  generationLimits,
  hexColorPattern,
  landCoverGeometry,
  landmarkModelLimits,
  modelBaseRole,
  modelFileContentTypes,
  nozzleProfiles,
  nozzleSizesMm,
  projectSettingLimits,
  routeGeometry,
  type Filament,
  type GenerateModelPayload,
  type GenerateModelResult,
  type ModelFile,
  type ModelPart,
  type ModelPartRole,
  type ModelProjectConfig,
  type SlotFilaments,
} from '@app/contracts';
import type { CrossSection, Manifold } from 'manifold-3d';
import {
  IsBuildingLayerRef,
  ProjectBuildingsMm,
  ProjectLandmarkModelsMm,
  ReadBuildingLayer,
} from '../buildings/building-layer-reader.js';
import { BuildBuildingsCutter } from '../buildings/building-solids.js';
import {
  BuildLandmarkModelsCutter,
  type LandmarkModelSource,
} from '../buildings/landmark-model-solids.js';
import { BuildBaseLayout } from '../base/base-layout.js';
import { BaseMeshCache, type BaseBuild } from '../base/base-solid.js';
import { CheckMagnetRoof, CutMagnetHoles } from '../base/magnet-holes.js';
import { CountBadEdges } from '../export/mesh-check.js';
import { ConcatBinaryStl, EncodeBinaryStl } from '../export/stl-writer.js';
import { EncodeStlZip } from '../export/stl-zip.js';
import { EncodeThreeMf } from '../export/threemf-writer.js';
import { ReadHeightGrid, type HeightGrid } from '../grid/grid-reader.js';
import {
  CleanLabels,
  MinPatchNodes,
  OpeningSize,
} from '../landcover/class-cleanup.js';
import {
  IsClassGridRef,
  ReadClassGrid,
} from '../landcover/class-grid-reader.js';
import {
  BuildCapFloor,
  BuildColorCap,
  type ColorCapOptions,
} from '../landcover/color-caps.js';
import {
  BuildColorLabels,
  GroupTerrainTypes,
  type ColorGrouping,
} from '../landcover/color-labels.js';
import {
  BuildLabelPolygons,
  BuildRegionSection,
} from '../landcover/region-polygons.js';
import { CleanLevelStrips } from '../landcover/level-strips.js';
import { FlattenWater } from '../landcover/water-flatten.js';
import { ComputeOutlineHeightRange } from '../mesh/outline-heights.js';
import { BuildSurfaceCutter } from '../mesh/surface-cutter.js';
import { CreateSurfaceSampler } from '../mesh/surface-sampler.js';
import {
  BuildTerrainManifold,
  ToSolidMesh,
  type SolidMesh,
} from '../mesh/terrain-solid.js';
import { SmoothHeightsForExaggeration } from '../mesh/terrain-smooth.js';
import { ComputeVerticalScale } from '../mesh/vertical-scale.js';
import {
  AssembleParts,
  RebuildFromMesh,
  type PartClaim,
} from '../parts/part-assembler.js';
import { CombineSameRole, MergePartsByFilament } from '../parts/part-merge.js';
import {
  BuildBridgeFootprint,
  BuildRoadFootprint,
} from '../roads/road-footprint.js';
import {
  IsRoadLayerRef,
  ProjectRoadsMm,
  ReadRoadLayer,
} from '../roads/road-layer-reader.js';
import {
  BuildWaterAreaSection,
  BuildWaterwayFootprint,
  IsWaterwayLayerRef,
  ProjectWaterAreasMm,
  ProjectWaterwaysMm,
  ReadWaterwayLayer,
} from '../waterways/waterway-layer-reader.js';

const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Part name shown in slicers, followed by the filament label.
 */
const partNames: Record<ModelPartRole, string> = {
  body: 'Terrain',
  route: 'Route',
  buildings: 'Buildings',
  water: 'Water',
  forest: 'Forest',
  green: 'Green',
  urban: 'Urban',
  snow: 'Snow',
  roads: 'Roads',
};

/**
 * A finished part: its mesh, display color, 3MF name and the roles it prints.
 */
interface BuiltPart {
  role: ModelPartRole;
  members: ModelPartRole[];
  color: string;
  name: string;
  mesh: SolidMesh;
}

/**
 * Cleaned color labels of the grid nodes and the color groups they refer to.
 */
interface LandCover {
  labels: Uint8Array;
  grouping: ColorGrouping;
}

/**
 * One file of a model before it is stored: its role, format and bytes.
 */
type ModelFileOutput = Pick<ModelFile, 'role' | 'format'> & {
  data: Uint8Array;
};

// Uploads to R2 at once for one model (the buffers are in memory already)
const uploadConcurrency = 4;

/**
 * Map items with an async function, at most `limit` at a time, keeping the
 * order of the results. The first failure rejects (running calls finish).
 */
async function MapLimited<T, R>(
  items: readonly T[],
  limit: number,
  Work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;

  /**
   * Take the next item until none is left.
   */
  const Lane = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;

      results[index] = await Work(items[index], index);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => Lane()),
  );

  return results;
}

/**
 * Round to a number of decimals.
 */
function Round(value: number, decimals: number): number {
  const factor = 10 ** decimals;

  return Math.round(value * factor) / factor;
}

/**
 * True for a number in a range (inclusive).
 */
function InRange(value: unknown, min: number, max: number): boolean {
  return typeof value === 'number' && value >= min && value <= max;
}

/**
 * Catalog filament of a part: the body prints in the `terrain` slot, every
 * other part in the slot of the same name.
 */
function PartFilament(
  role: ModelPartRole,
  project: ModelProjectConfig,
): Filament {
  return project.palette[role === 'body' ? 'terrain' : role];
}

/**
 * Data attribution written into the 3MF and the STL ZIP. WorldCover is always
 * read (water is always its own region); the OSM line is added only when the
 * model prints OSM data (buildings, roads or waterways).
 */
function AttributionText(hasOsm: boolean): string {
  const lines = [
    'Elevation data: AWS Terrain Tiles (https://github.com/tilezen/joerd/blob/master/docs/attribution.md)',
    'Land cover: © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium, CC BY 4.0 (https://esa-worldcover.org)',
  ];

  if (hasOsm) {
    lines.push(
      'Building, road and waterway data © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)',
    );
  }

  return lines.join('\n');
}

/**
 * Generates model files from a height grid, the land-cover class grid, the
 * route, the OSM buildings, roads, waterways and water areas, and project
 * settings: terrain body, terrain color caps (OSM water joins the water), a
 * road inlay with flush bridges, a raised route part and a buildings part,
 * merged by filament, with magnet holes in the body's underside; plus the
 * base tray for the frame shape and size. Writes part STLs, the base STL, a
 * 3MF and an STL ZIP.
 */
@Injectable()
export class ModelGeneratorService {
  private readonly logger = new Logger(ModelGeneratorService.name);
  private readonly baseMeshCache = new BaseMeshCache();

  constructor(
    private readonly storageService: StorageService,
    private readonly manifoldService: ManifoldService,
    private readonly objectStorage: ObjectStorageService,
    private readonly fileClientService: FileClientService,
  ) {}

  /**
   * Build the parts, check them, merge parts that share a filament, and put
   * in R2 (`Model/Current/<projectId>/<modelId>/`, each file registered): one
   * `<role>.stl` per part, `base.stl`, `base.3mf`, `piece.stl`, `model.3mf`
   * and `parts.zip`. The class grid is always read: water is always its own
   * recessed region. Heights are smoothed first (small areas, wider in flat
   * areas that print with a high exaggeration), so every
   * part sees the same surface. The height range for exaggeration only counts
   * terrain inside the outline (after water is flattened).
   */
  async Generate(payload: GenerateModelPayload): Promise<GenerateModelResult> {
    // Time and memory of each step, logged at the end
    const timer = new StepTimer(true);

    this.ValidatePayload(payload);

    const { project, grid: gridResult, modelId } = payload;
    const { shape, sizeMm } = project.frame;
    const buildingsEnabled = project.buildings.enabled;
    const roadsEnabled = project.roads.enabled;
    const [grid, routeCoordinates, buildingLayer, roadLayer, waterwayLayer] =
      await Promise.all([
        ReadHeightGrid(this.storageService, gridResult),
        ReadStoredRoute(this.objectStorage, payload.route),
        buildingsEnabled && payload.buildings
          ? ReadBuildingLayer(this.storageService, payload.buildings, project)
          : Promise.resolve(null),
        roadsEnabled && payload.roads
          ? ReadRoadLayer(this.storageService, payload.roads, project)
          : Promise.resolve(null),
        ReadWaterwayLayer(this.storageService, payload.waterways, project),
      ]);
    const roadFeatures = roadLayer?.features ?? [];
    const buildingFeatures = buildingLayer?.features ?? [];

    // The solids use the nozzle the layer was built for (unused without one)
    const nozzleMm = buildingLayer?.nozzleMm ?? nozzleSizesMm[0];
    const classes = await ReadClassGrid(
      this.storageService,
      gridResult,
      grid.cols * grid.rows,
    );

    timer.Mark('read');

    const outlineMm = BuildFrameOutlineMm(shape, sizeMm);
    const scaleMmPerMeter = sizeMm / project.area.sizeMeters;
    const cellMm = grid.cellMeters * scaleMmPerMeter;

    /**
     * Exaggeration a smoothed grid prints with (outline heights only).
     */
    const ExaggerationOf = (smoothed: HeightGrid): number =>
      ComputeVerticalScale({
        ...ComputeOutlineHeightRange(
          smoothed,
          outlineMm,
          scaleMmPerMeter,
          cellMm * 1.5,
        ),
        sizeMm,
        sizeMeters: project.area.sizeMeters,
        terrain: project.terrain,
      }).exaggeration;

    // Before the land cover: water flattening and labels use the smoothed
    // heights. Flat areas (high exaggeration) are smoothed wider, steep
    // terrain at a low exaggeration (noise too low to see) narrower or not.
    const smoothing = SmoothHeightsForExaggeration(
      grid,
      scaleMmPerMeter,
      ExaggerationOf,
    );
    const smoothingMeters = smoothing.sigmaMeters;

    timer.Mark('smooth');

    // Before the height range: flat water changes the heights
    const landCover = this.PrepareLandCover(
      grid,
      classes,
      project.colors.filaments,
      cellMm,
      modelId,
    );
    const regionPolygons = BuildLabelPolygons(
      landCover.labels,
      { ...grid, scaleMmPerMeter },
      landCover.grouping.priorities,
    );

    timer.Mark('landCover');

    const heightRange = ComputeOutlineHeightRange(
      grid,
      outlineMm,
      scaleMmPerMeter,
      cellMm * 1.5,
    );
    const scale = ComputeVerticalScale({
      ...heightRange,
      sizeMm,
      sizeMeters: project.area.sizeMeters,
      terrain: project.terrain,
    });
    const sampler = CreateSurfaceSampler(grid, scale);
    const routeMm = ProjectRouteMm(
      routeCoordinates,
      project.area,
      scaleMmPerMeter,
    );
    const buildingsMm = ProjectBuildingsMm(
      buildingFeatures,
      project.area,
      scaleMmPerMeter,
    );
    const landmarkModelsMm = ProjectLandmarkModelsMm(
      buildingFeatures,
      project.area,
      scaleMmPerMeter,
    );
    const roadsMm = ProjectRoadsMm(roadFeatures, project.area, scaleMmPerMeter);
    const waterwaysMm = ProjectWaterwaysMm(
      waterwayLayer.features,
      project.area,
      scaleMmPerMeter,
    );
    const waterAreasMm = ProjectWaterAreasMm(
      waterwayLayer.features,
      project.area,
      scaleMmPerMeter,
    );

    const landmarkSources: LandmarkModelSource[] = await Promise.all(
      landmarkModelsMm.map(async (model) => ({
        model,
        bytes: await this.ReadLandmarkModel(model.storedPath),
      })),
    );

    timer.Mark('project');

    const wasm = this.manifoldService.GetToplevel();
    const scope = new WasmScope();
    let builtParts: BuiltPart[];
    let buildingCount = 0;
    let landmarkModelCount = 0;

    try {
      const body = scope.Track(
        BuildTerrainManifold(wasm, sampler, outlineMm, cellMm),
      );

      timer.Mark('body');

      const footprint = BuildRouteFootprint(
        wasm,
        routeMm,
        outlineMm,
        project.route.widthMm,
      );

      timer.Mark('routeFootprint');

      // Landmark models win over roads, water and buildings (not the route)
      const landmarkModels = BuildLandmarkModelsCutter(
        wasm,
        landmarkSources,
        sampler,
        { sizeMm, nozzleMm, cellMm },
      );

      if (landmarkModels) {
        scope.Track(landmarkModels.cutter);
        scope.Track(landmarkModels.clearance);
        scope.Track(landmarkModels.footprint);
        landmarkModelCount = landmarkModels.count;
      }

      /**
       * A region without the landmark model footprints (the region is freed).
       */
      const GiveWayToModels = (
        region: CrossSection | null,
      ): CrossSection | null => {
        if (!region || !landmarkModels) {
          return region;
        }

        const cut = region.subtract(landmarkModels.footprint);

        region.delete();

        return cut;
      };

      // The level strips are cleaned against the models like the route. The
      // strips are cut back from this shrunk by `routeInsetMm`, so the model
      // footprint is grown first: water and roads then stay a hairline gap
      // outside the model column (footprint + `columnGrowMm`), and the
      // models need not cut them again
      const modelCore = landmarkModels
        ? scope.Track(
            landmarkModels.footprint.offset(
              landCoverGeometry.routeInsetMm +
                landmarkModelLimits.columnGrowMm +
                2 * generationLimits.partGapMm,
              'Miter',
              2,
            ),
          )
        : null;
      const levelRoute =
        footprint && modelCore
          ? scope.Track(footprint.add(modelCore))
          : (footprint ?? modelCore);

      timer.Mark('landmarkModels');

      const claims: PartClaim[] = [];
      const membersByRole = new Map<ModelPartRole, ModelPartRole[]>([
        ['body', ['body']],
        ['buildings', ['buildings']],
        ['route', ['route']],
        ['roads', ['roads']],
      ]);

      if (footprint) {
        scope.Track(footprint);
      }

      // Claim order sets the priority (later wins):
      // route > roads (bridges first) > water > buildings > other color caps > body
      const waterGroup = landCover.grouping.groups.find((group) =>
        group.types.includes('water'),
      );
      const RegionOf = (label: number | undefined) => {
        const polygons =
          label === undefined ? undefined : regionPolygons.get(label);
        const region = polygons
          ? BuildRegionSection(wasm, polygons, outlineMm)
          : null;

        return region ? scope.Track(region) : null;
      };
      const flatRegions = landCover.grouping.groups
        .filter((group) => group !== waterGroup)
        .map((group) => ({ group, region: RegionOf(group.label) }));

      // Water is the WorldCover water plus the OSM waterways and water areas
      const waterParts = [
        RegionOf(waterGroup?.label),
        waterwaysMm.length > 0
          ? BuildWaterwayFootprint(wasm, waterwaysMm, outlineMm)
          : null,
        BuildWaterAreaSection(wasm, waterAreasMm, outlineMm),
      ]
        .filter((section): section is CrossSection => section !== null)
        .map((section) => scope.Track(section));
      let waterInput: CrossSection | null = waterParts[0] ?? null;

      if (waterParts.length > 1) {
        waterInput = scope.Track(wasm.CrossSection.union(waterParts));
      }

      timer.Mark('regions');

      // Water and roads are recessed and bridges flush: clean their steps
      // against each other and the route
      const levels = CleanLevelStrips(
        wasm,
        {
          water: GiveWayToModels(waterInput ? scope.Release(waterInput) : null),
          roads: GiveWayToModels(
            roadsMm.length > 0
              ? BuildRoadFootprint(wasm, roadsMm, outlineMm)
              : null,
          ),
          bridges: GiveWayToModels(
            roadsMm.length > 0
              ? BuildBridgeFootprint(wasm, roadsMm, outlineMm)
              : null,
          ),
        },
        levelRoute,
        outlineMm,
      );
      const waterRegion = levels.water ? scope.Track(levels.water) : null;
      const roadRegion = levels.roads ? scope.Track(levels.roads) : null;
      const bridgeRegion = levels.bridges ? scope.Track(levels.bridges) : null;

      timer.Mark('levelStrips');

      const capFloor =
        flatRegions.some((item) => item.region) ||
        waterRegion ||
        roadRegion ||
        bridgeRegion
          ? scope.Track(BuildCapFloor(wasm, sampler, outlineMm, cellMm))
          : null;

      timer.Mark('capFloor');

      /**
       * Claim the caps of one or more regions as one part (the regions are
       * freed). Caps of one role at different levels (roads and bridges)
       * are unioned into one claim.
       */
      const ClaimCaps = (
        role: ModelPartRole,
        items: Array<{ region: CrossSection | null; options: ColorCapOptions }>,
      ): void => {
        const cutters: Manifold[] = [];
        const clearances: Manifold[] = [];

        for (const { region, options } of items) {
          if (!region || !capFloor) {
            continue;
          }

          const cap = BuildColorCap(wasm, region, body, capFloor, options);

          scope.Free(region);

          if (cap) {
            cutters.push(scope.Track(cap.cutter));
            clearances.push(scope.Track(cap.clearance));
          }
        }

        if (cutters.length === 0) {
          return;
        }

        claims.push({
          role,
          cutter:
            cutters.length === 1
              ? cutters[0]
              : scope.Track(wasm.Manifold.union(cutters)),
          clearance:
            clearances.length === 1
              ? clearances[0]
              : scope.Track(wasm.Manifold.union(clearances)),
        });
      };

      for (const { group, region } of flatRegions) {
        ClaimCaps(group.types[0], [{ region, options: {} }]);
        membersByRole.set(group.types[0], [...group.types]);
      }

      timer.Mark('colorCaps');

      // Buildings give way to the route, water, roads and bridges. They stop
      // short of the route: its cutter walls lean by a few microns, and a
      // building flush with the footprint left a body sheet with holes (genus)
      const routeObstacle = footprint
        ? scope.Track(
            footprint.offset(
              buildingGeometry.routeMarginMm,
              'Round',
              2,
              routeGeometry.circleSegments,
            ),
          )
        : null;
      const obstacleParts = [
        routeObstacle,
        waterRegion,
        roadRegion,
        bridgeRegion,
      ].filter((section): section is CrossSection => section !== null);
      const obstacles =
        obstacleParts.length > 0
          ? scope.Track(wasm.CrossSection.union(obstacleParts))
          : null;
      const buildings = BuildBuildingsCutter(wasm, buildingsMm, sampler, {
        zScale: scale.zScale,
        cellMm,
        obstacles,
        profile: nozzleProfiles[nozzleMm],
      });

      if (obstacles) {
        scope.Free(obstacles);
      }

      if (routeObstacle) {
        scope.Free(routeObstacle);
      }

      if (buildings) {
        buildingCount = buildings.count;
        claims.push({
          role: 'buildings',
          cutter: scope.Track(buildings.cutter),
          clearance: scope.Track(buildings.pocket),
        });
      }

      timer.Mark('buildings');

      // Recessed caps also take the building volume above the body
      const clearanceTopZ = buildings
        ? buildings.cutter.boundingBox().max[2]
        : undefined;

      ClaimCaps('water', [
        {
          region: waterRegion,
          options: { levelMm: landCoverGeometry.levelMm.water, clearanceTopZ },
        },
      ]);
      ClaimCaps('roads', [
        {
          region: roadRegion,
          options: { levelMm: landCoverGeometry.levelMm.roads, clearanceTopZ },
        },
        { region: bridgeRegion, options: { clearanceTopZ } },
      ]);

      timer.Mark('waterRoadCaps');

      // After water and roads (the models win over them), before the route.
      // Water, roads and buildings were already cut back in 2D (above, and
      // in the building layer), so only the body and the color caps give up
      // volume to the models
      if (landmarkModels) {
        claims.push({
          role: 'buildings',
          cutter: landmarkModels.cutter,
          clearance: landmarkModels.clearance,
          skipRoles: ['water', 'roads', 'buildings'],
        });
      }

      if (capFloor) {
        scope.Free(capFloor);
      }

      if (footprint) {
        claims.push({
          role: 'route',
          cutter: scope.Track(
            BuildSurfaceCutter(footprint, sampler, {
              bottomOffsetMm: -routeGeometry.embedMm,
              topOffsetMm: routeGeometry.heightMm,
              cellMm,
            }),
          ),
        });
      }

      timer.Mark('routeCutter');

      const assembled = AssembleParts(
        wasm,
        scope.Release(body),
        claims,
        outlineMm,
      );

      timer.Mark('assemble');

      const holeCenters = BuildBaseLayout(shape, sizeMm).holes;

      // Magnet holes go into the body's underside; every other part stays above their roof
      for (const part of assembled) {
        scope.Track(part.solid);

        if (part.role === 'body') {
          const drilled = scope.Track(
            CutMagnetHoles(wasm, part.solid, holeCenters),
          );

          scope.Free(part.solid);
          part.solid = drilled;

          // Sub-micron handles of degenerate triangles: rebuild the body from its mesh
          if (drilled.genus() !== 0) {
            part.solid = scope.Track(RebuildFromMesh(wasm, drilled));
            scope.Free(drilled);
            this.logger.log(
              `Model ${modelId}: body rebuilt from its mesh, genus ${part.solid.genus()}`,
            );
          }
        } else {
          CheckMagnetRoof(part.role, part.solid);
        }

        this.CheckPart(part.role, part.solid);
      }

      timer.Mark('holesAndChecks');

      // Checked one by one first: a merged body has more than one shell.
      // The landmark models join the buildings part first.
      const merged = MergePartsByFilament(
        wasm,
        scope,
        CombineSameRole(wasm, scope, assembled).map((part) => ({
          role: part.role,
          members: membersByRole.get(part.role) ?? [part.role],
          solid: part.solid,
        })),
        (role) => PartFilament(role, project).id,
      );

      timer.Mark('merge');

      builtParts = merged.map((part) => {
        const filament = PartFilament(part.role, project);
        const label = part.members.map((member) => partNames[member]);

        return {
          role: part.role,
          members: part.members,
          color: filament.hex,
          name: `${label.join(' + ')} - ${FilamentLabel(filament)}`,
          mesh: ToSolidMesh(part.solid),
        };
      });

      timer.Mark('toMesh');
    } finally {
      scope.Dispose();
    }

    const triangleCount = builtParts.reduce(
      (sum, part) => sum + part.mesh.triangleCount,
      0,
    );

    if (triangleCount > generationLimits.maxTriangles) {
      throw CreateRpcError(
        apiErrorCodes.tooManyTriangles,
        `Model has ${triangleCount} triangles (limit ${generationLimits.maxTriangles})`,
        { triangleCount, limit: generationLimits.maxTriangles },
      );
    }

    const HasMember = (roles: readonly ModelPartRole[]): boolean =>
      builtParts.some((part) =>
        part.members.some((member) => roles.includes(member)),
      );
    const hasRoute = HasMember(['route']);
    const hasBuildings = HasMember(['buildings']);
    const hasRoads = HasMember(['roads']);
    const hasWater = HasMember(['water']);
    const waterwayCount = hasWater ? waterwaysMm.length : 0;
    const waterAreaCount = hasWater ? waterAreasMm.length : 0;

    if (!hasRoute) {
      this.logger.warn(`Model ${modelId}: route left no printable part`);
    }

    if (buildingFeatures.length > 0 && !hasBuildings) {
      this.logger.warn(
        `Model ${modelId}: ${buildingFeatures.length} buildings left no printable part`,
      );
    }

    const base = this.baseMeshCache.Get(wasm, shape, sizeMm);

    timer.Mark('base');

    const files = await this.WriteFiles(
      project.projectId,
      modelId,
      builtParts,
      base,
      AttributionText(
        hasBuildings || hasRoads || waterwayCount > 0 || waterAreaCount > 0,
      ),
    );

    timer.Mark('write');

    const bodyBox = builtParts[0].mesh.boundingBox;
    const minZ = Math.min(
      ...builtParts.map((part) => part.mesh.boundingBox.min[2]),
    );
    const maxZ = Math.max(
      ...builtParts.map((part) => part.mesh.boundingBox.max[2]),
    );
    const parts: ModelPart[] = builtParts.map((part) => ({
      role: part.role,
      members: part.members,
      name: part.name,
      color: part.color.toLowerCase(),
      triangleCount: part.mesh.triangleCount,
      volumeMm3: Round(part.mesh.volume, 1),
    }));
    const elapsedMs = Math.round(timer.ElapsedMs());

    this.logger.log(
      `Model ${modelId}: ${shape} ${sizeMm} mm, ${parts.length} parts, ${triangleCount} triangles, x${scale.exaggeration.toFixed(2)}, smoothing ${smoothingMeters.toFixed(1)} m, ${elapsedMs} ms`,
    );

    // Where the time and memory went, and the triangles of each part
    this.logger.log(`Model ${modelId} steps: ${timer.Summary()}`);
    this.logger.log(
      `Model ${modelId} part triangles: ${parts.map((part) => `${part.role} ${part.triangleCount}`).join(', ')}; ${buildingCount} buildings, ${landmarkModelCount} landmark models`,
    );

    return {
      modelId,
      files,
      parts,
      base: base.info,
      triangleCount,
      stats: {
        shape,
        sizeMm,
        widthMm: Round(bodyBox.max[0] - bodyBox.min[0], 2),
        depthMm: Round(bodyBox.max[1] - bodyBox.min[1], 2),
        cellMm: Round(cellMm, 3),
        exaggeration: Round(scale.exaggeration, 2),
        reliefMm: Round(scale.reliefMm, 2),
        heightMm: Round(maxZ - minZ, 2),
        minElevationM: Round(heightRange.minHeight, 1),
        maxElevationM: Round(heightRange.maxHeight, 1),
        elapsedMs,
        routeLengthMm: hasRoute ? Round(PathLengthMm(routeMm), 1) : 0,
        routePointCount: routeMm.length,
        ...(buildingsEnabled
          ? {
              buildingCount: hasBuildings ? buildingCount : 0,
              landmarkModelCount: hasBuildings ? landmarkModelCount : 0,
            }
          : {}),
        ...(roadsEnabled
          ? {
              roadCount: hasRoads ? roadsMm.length : 0,
              minorRoads: roadLayer?.meta.minorRoads ?? 'tooCoarse',
            }
          : {}),
        waterwayCount,
        waterAreaCount,
        manyTriangles: triangleCount > generationLimits.warnTriangles,
      },
    };
  }

  /**
   * Color labels of the grid nodes: terrain types grouped by filament, no
   * data resolved, then cleaned so every patch can print. Water patches that
   * are nearly level are flattened in `grid.heights` (water is always its own
   * group, so lakes print flat in every model).
   */
  private PrepareLandCover(
    grid: HeightGrid,
    classes: Uint8Array,
    filaments: SlotFilaments,
    cellMm: number,
    modelId: string,
  ): LandCover {
    const grouping = GroupTerrainTypes(filaments);
    const layout = { cols: grid.cols, rows: grid.rows };
    const labels = CleanLabels(
      {
        ...layout,
        labels: BuildColorLabels(classes, grid.heights, grouping.labelByType),
      },
      grouping.priorities,
      OpeningSize(cellMm),
      MinPatchNodes(cellMm),
    );
    const flattened = FlattenWater(
      grid.heights,
      { ...layout, labels },
      grouping.labelByType.water,
      landCoverGeometry.waterFlatRangeM,
    );

    this.logger.log(
      `Model ${modelId}: ${grouping.groups.length} color groups, ${flattened} water patches flattened`,
    );

    return { labels, grouping };
  }

  /**
   * The STL bytes of a landmark model of the layer, from R2. A missing file
   * (the model was deleted after the layer was built) is MODEL_FAILED.
   */
  private async ReadLandmarkModel(storedPath: string): Promise<Uint8Array> {
    const bytes = await this.objectStorage.GetObjectOrNull(storedPath);

    if (!bytes) {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        `Landmark model file ${storedPath} is missing`,
      );
    }

    return bytes;
  }

  /**
   * Throw MODEL_FAILED unless a part is a valid, closed solid.
   * The body must have genus 0; a route loop is a ring, so other parts may not.
   */
  private CheckPart(role: ModelPartRole, solid: Manifold): void {
    const status = solid.status();
    const genusOk = role !== 'body' || solid.genus() === 0;

    if (status !== 'NoError' || solid.isEmpty() || !genusOk) {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        `Part ${role} is not a valid manifold (${status}, genus ${solid.genus()})`,
      );
    }

    const mesh = solid.getMesh();
    const badEdges = CountBadEdges(
      new Uint32Array(mesh.triVerts),
      mesh.numVert,
    );

    if (badEdges > 0) {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        `Part ${role} has ${badEdges} open or duplicated edges`,
      );
    }
  }

  /**
   * Write one STL per part, the base STL and 3MF, the piece STL, the model
   * 3MF and the STL ZIP.
   * - The model 3MF holds the terrain parts only (from nameplate N5 on); the
   *   base has its own uncolored 3MF (`base.3mf`) and its own STL, centered
   *   like the standalone base file. The ZIP still carries the base STL.
   * - `piece.stl` is every part STL in one file, each part its own shell.
   * - The attribution goes into the model 3MF description and an
   *   `ATTRIBUTION.txt` in the ZIP.
   * The files go to R2 (`StoreFiles`).
   */
  private async WriteFiles(
    projectId: string,
    modelId: string,
    builtParts: BuiltPart[],
    base: BaseBuild,
    attribution: string,
  ): Promise<ModelFile[]> {
    const stls = builtParts.map((part) =>
      EncodeBinaryStl(
        part.mesh.vertProperties,
        part.mesh.triVerts,
        part.mesh.numProp,
      ),
    );
    const baseStl = EncodeBinaryStl(
      base.mesh.vertProperties,
      base.mesh.triVerts,
      base.mesh.numProp,
    );

    // The model 3MF builds its XML here, then compresses in one worker
    // thread; the STL ZIP is compressed here meanwhile (it starts in the next
    // microtask, after the 3MF has handed its XML to the worker). One worker
    // only: a worker per archive cost about 80 MB more RAM to save 0.1 s.
    const [threeMf, zip] = await Promise.all([
      EncodeThreeMf(
        builtParts.map((part) => ({
          name: part.name,
          color: part.color,
          vertProperties: part.mesh.vertProperties,
          triVerts: part.mesh.triVerts,
          numProp: part.mesh.numProp,
          numVert: part.mesh.numVert,
        })),
        'MyTrophy',
        attribution,
      ),
      Promise.resolve().then(() =>
        EncodeStlZip(
          [
            ...builtParts.map((part, index) => ({
              name: ModelDownloadName(
                IdDownloadStem(modelId),
                part.role,
                'stl',
              ),
              stl: stls[index],
            })),
            {
              name: ModelDownloadName(
                IdDownloadStem(modelId),
                modelBaseRole,
                'stl',
              ),
              stl: baseStl,
            },
          ],
          { 'ATTRIBUTION.txt': `${attribution}\n` },
        ),
      ),
    ]);

    // The base alone, after the model 3MF, so one worker runs at a time
    const baseThreeMf = await EncodeThreeMf([], 'MyTrophy base', undefined, [
      {
        name: `Base (${base.info.widthMm} x ${base.info.depthMm} mm)`,
        vertProperties: base.mesh.vertProperties,
        triVerts: base.mesh.triVerts,
        numProp: base.mesh.numProp,
        numVert: base.mesh.numVert,
        offset: [0, 0, 0],
      },
    ]);
    const outputs: ModelFileOutput[] = [
      ...builtParts.map((part, index) => ({
        role: part.role,
        format: 'stl' as const,
        data: stls[index],
      })),
      { role: modelBaseRole, format: 'stl', data: baseStl },
      { role: modelBaseRole, format: '3mf', data: baseThreeMf },
      { role: 'piece', format: 'stl', data: ConcatBinaryStl(stls) },
      { role: 'model', format: '3mf', data: threeMf },
      { role: 'parts', format: 'zip', data: zip },
    ];

    return this.StoreFiles(projectId, modelId, outputs);
  }

  /**
   * Put the files of a model in R2 and register each one (`docs_file`, with
   * its SHA-256). The keys come from file-service by docs type and must be
   * files of this model in `Model/Current/`. At most `uploadConcurrency`
   * uploads run at once. On a failure every object put so far is deleted
   * with its row, then the error is thrown.
   */
  private async StoreFiles(
    projectId: string,
    modelId: string,
    outputs: ModelFileOutput[],
  ): Promise<ModelFile[]> {
    const started = Date.now();
    const keys = await Promise.all(
      outputs.map(async (output) => {
        const { key } = await this.fileClientService.ResolveKey({
          docsTypeCode: ModelFileDocsType(output.role, output.format),
          vars: { projectId, modelId },
          fileName: `${output.role}.${output.format}`,
        });

        if (
          !IsModelFileKey(key, projectId, modelId) ||
          !key.startsWith('Model/Current/')
        ) {
          throw new Error(`Unexpected key ${key} for model ${modelId}`);
        }

        return key;
      }),
    );
    const putKeys: string[] = [];

    try {
      const files = await MapLimited(
        outputs,
        uploadConcurrency,
        async (output, index): Promise<ModelFile> => {
          const key = keys[index];

          await CallObjectStorage(() =>
            this.objectStorage.PutObject(
              key,
              output.data,
              modelFileContentTypes[output.format],
            ),
          );
          putKeys.push(key);

          const record = await this.fileClientService.Register({
            docsTypeCode: ModelFileDocsType(output.role, output.format),
            key,
            checksum: createHash('sha256').update(output.data).digest('hex'),
          });

          return {
            role: output.role,
            format: output.format,
            path: key,
            fileId: record.id,
            bytes: output.data.byteLength,
          };
        },
      );

      this.logger.log(
        `Model ${modelId}: ${files.length} files (${files.reduce((sum, file) => sum + file.bytes, 0)} bytes) put in R2 in ${Date.now() - started} ms`,
      );

      return files;
    } catch (error) {
      // file-service deletes the object and, when registered, its row
      await Promise.all(
        putKeys.map((key) =>
          this.fileClientService.DeleteByKey(key).catch((removeError) => {
            this.logger.error(`Could not remove ${key}`, removeError);
          }),
        ),
      );

      throw error;
    }
  }

  /**
   * Reject payloads that cannot be built. Throws INVALID_PAYLOAD, or
   * TOO_MANY_COLORS when the print needs more colors than the project allows.
   * The grid must always carry its class grid (water is always a region),
   * and the waterway layer is always required.
   */
  private ValidatePayload(payload: GenerateModelPayload): void {
    const project = payload?.project;
    const colors = project?.colors;
    const palette: Partial<Record<string, Partial<Filament>>> =
      project?.palette ?? {};

    // Every slot needs its catalog filament: the same id, the project's material, a hex color
    const colorsValid =
      (filamentMaterials as readonly unknown[]).includes(colors?.material) &&
      (colorLimits as readonly unknown[]).includes(colors.maxColors) &&
      colorSlots.every((slot) => {
        const filament = palette[slot];

        return (
          typeof filament?.id === 'string' &&
          filament.id === colors.filaments?.[slot] &&
          filament.material === colors.material &&
          typeof filament.hex === 'string' &&
          hexColorPattern.test(filament.hex)
        );
      });

    // With buildings or roads on, a layer is required; off means no layer
    const buildingsValid =
      project?.buildings?.enabled === true
        ? IsBuildingLayerRef(payload.buildings)
        : project?.buildings?.enabled === false &&
          (payload.buildings === null || payload.buildings === undefined);
    const roadsValid =
      project?.roads?.enabled === true
        ? IsRoadLayerRef(payload.roads)
        : project?.roads?.enabled === false &&
          (payload.roads === null || payload.roads === undefined);
    const valid =
      typeof payload?.modelId === 'string' &&
      uuidV4Pattern.test(payload.modelId) &&
      (frameShapes as readonly unknown[]).includes(project?.frame?.shape) &&
      (frameSizesMm as readonly number[]).includes(project.frame.sizeMm) &&
      typeof project.area?.sizeMeters === 'number' &&
      project.area.sizeMeters > 0 &&
      typeof project.terrain?.minThicknessMm === 'number' &&
      InRange(
        project.route?.widthMm,
        projectSettingLimits.minRouteWidthMm,
        projectSettingLimits.maxRouteWidthMm,
      ) &&
      colorsValid &&
      IsClassGridRef(payload.grid) &&
      buildingsValid &&
      roadsValid &&
      IsWaterwayLayerRef(payload.waterways) &&
      IsRouteFileRef(payload.route);

    if (!valid) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'Invalid model payload',
      );
    }

    const colorCount = CountPrintColors(project);

    if (colorCount > project.colors.maxColors) {
      throw CreateRpcError(
        apiErrorCodes.tooManyColors,
        'Too many print colors',
        { colorCount, maxColors: project.colors.maxColors },
      );
    }
  }
}

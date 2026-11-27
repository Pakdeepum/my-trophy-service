import { Injectable, Logger } from '@nestjs/common';
import {
  BuildFrameOutlineMm,
  CountPrintColors,
  CreateRpcError,
  FilamentLabel,
  ModelDownloadName,
  ModelFilePath,
  NeedsLandCover,
  StorageService,
  storageAreas,
  type PlanePoint,
} from '@app/common';
import {
  apiErrorCodes,
  baseGeometry,
  colorLimits,
  colorSlots,
  filamentMaterials,
  frameShapes,
  frameSizesMm,
  generationLimits,
  hexColorPattern,
  landCoverGeometry,
  modelBaseRole,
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
import type { Manifold } from 'manifold-3d';
import {
  IsBuildingLayerRef,
  ProjectBuildingsMm,
  ReadBuildingLayer,
} from '../buildings/building-layer-reader.js';
import { BuildBuildingsCutter } from '../buildings/building-solids.js';
import { BuildBaseLayout } from '../base/base-layout.js';
import { BaseMeshCache, type BaseBuild } from '../base/base-solid.js';
import { CheckMagnetRoof, CutMagnetHoles } from '../base/magnet-holes.js';
import { CountBadEdges } from '../export/mesh-check.js';
import { EncodeBinaryStl } from '../export/stl-writer.js';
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
import { BuildCapFloor, BuildColorCap } from '../landcover/color-caps.js';
import {
  BuildColorLabels,
  GroupTerrainTypes,
  bodyLabel,
  type ColorGrouping,
} from '../landcover/color-labels.js';
import {
  BuildLabelPolygons,
  BuildRegionSection,
} from '../landcover/region-polygons.js';
import { FlattenWater } from '../landcover/water-flatten.js';
import { ManifoldService } from '../manifold/manifold.service.js';
import { WasmScope } from '../manifold/wasm-scope.js';
import { ComputeOutlineHeightRange } from '../mesh/outline-heights.js';
import { BuildSurfaceCutter } from '../mesh/surface-cutter.js';
import { CreateSurfaceSampler } from '../mesh/surface-sampler.js';
import {
  BuildTerrainManifold,
  ToSolidMesh,
  type SolidMesh,
} from '../mesh/terrain-solid.js';
import { SmoothHeights } from '../mesh/terrain-smooth.js';
import { ComputeVerticalScale } from '../mesh/vertical-scale.js';
import { AssembleParts, type PartClaim } from '../parts/part-assembler.js';
import { MergePartsByFilament } from '../parts/part-merge.js';
import { BuildRoadFootprint } from '../roads/road-footprint.js';
import {
  IsRoadLayerRef,
  ProjectRoadsMm,
  ReadRoadLayer,
} from '../roads/road-layer-reader.js';
import { BuildRouteFootprint } from '../route/route-footprint.js';
import {
  IsRouteFileRef,
  PathLengthMm,
  ProjectRouteMm,
  ReadStoredRoute,
} from '../route/route-path.js';

const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const maxRouteHeightMm = 10;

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
 * Roles of the terrain color parts (caps).
 */
const landCoverRoles: readonly ModelPartRole[] = [
  'water',
  'forest',
  'green',
  'urban',
  'snow',
];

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
 * Data attribution written into the 3MF and the STL ZIP. The WorldCover line
 * is added only when the model has a terrain color part, the OSM line only
 * when it has a buildings or a roads part.
 */
function AttributionText(hasLandCover: boolean, hasOsm: boolean): string {
  const lines = [
    'Elevation data: AWS Terrain Tiles (https://github.com/tilezen/joerd/blob/master/docs/attribution.md)',
  ];

  if (hasLandCover) {
    lines.push(
      'Land cover: © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium, CC BY 4.0 (https://esa-worldcover.org)',
    );
  }

  if (hasOsm) {
    lines.push(
      'Building and road data © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)',
    );
  }

  return lines.join('\n');
}

/**
 * Generates model files from a height grid, the land-cover class grid, the
 * route, the OSM buildings and roads, and project settings: terrain body,
 * terrain color caps, a road inlay, a raised route part and a buildings part,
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
  ) {}

  /**
   * Build the parts, check them, merge parts that share a filament, and write
   * `models/<modelId>/`: one `<role>.stl` per part, `base.stl`, `model.3mf`
   * and `parts.zip`. The class grid is read only when a terrain type has its own
   * filament. Heights are smoothed first (small areas only), so every part
   * sees the same surface. The height range for exaggeration only counts
   * terrain inside the outline (after water is flattened).
   */
  async Generate(payload: GenerateModelPayload): Promise<GenerateModelResult> {
    const startedAt = Date.now();

    this.ValidatePayload(payload);

    const { project, grid: gridResult, modelId } = payload;
    const { shape, sizeMm } = project.frame;
    const buildingsEnabled = project.buildings.enabled;
    const roadsEnabled = project.roads.enabled;
    const [grid, routeCoordinates, buildingFeatures, roadFeatures] =
      await Promise.all([
        ReadHeightGrid(this.storageService, gridResult),
        ReadStoredRoute(this.storageService, payload.route),
        buildingsEnabled && payload.buildings
          ? ReadBuildingLayer(this.storageService, payload.buildings, project)
          : Promise.resolve([]),
        roadsEnabled && payload.roads
          ? ReadRoadLayer(this.storageService, payload.roads, project)
          : Promise.resolve([]),
      ]);
    const classes = NeedsLandCover(project.colors)
      ? await ReadClassGrid(
          this.storageService,
          gridResult,
          grid.cols * grid.rows,
        )
      : null;
    const outlineMm = BuildFrameOutlineMm(shape, sizeMm);
    const scaleMmPerMeter = sizeMm / project.area.sizeMeters;
    const cellMm = grid.cellMeters * scaleMmPerMeter;

    // Before the land cover: water flattening and labels use the smoothed heights
    const smoothingMeters = SmoothHeights(grid);

    // Before the height range: flat water changes the heights
    const landCover = classes
      ? this.PrepareLandCover(
          grid,
          classes,
          project.colors.filaments,
          cellMm,
          modelId,
        )
      : null;
    const regionPolygons = landCover
      ? BuildLabelPolygons(
          landCover.labels,
          { ...grid, scaleMmPerMeter },
          landCover.grouping.priorities,
        )
      : new Map<number, PlanePoint[][]>();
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
    const roadsMm = ProjectRoadsMm(roadFeatures, project.area, scaleMmPerMeter);
    const wasm = this.manifoldService.GetToplevel();
    const scope = new WasmScope();
    let builtParts: BuiltPart[];
    let buildingCount = 0;

    try {
      const body = scope.Track(
        BuildTerrainManifold(wasm, sampler, outlineMm, cellMm),
      );
      const footprint = BuildRouteFootprint(
        wasm,
        routeMm,
        outlineMm,
        project.route.widthMm,
      );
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

      // Claim order sets the priority: route > buildings > roads > color caps > body
      const capFloor =
        regionPolygons.size > 0 || roadsMm.length > 0
          ? scope.Track(BuildCapFloor(wasm, sampler, outlineMm, cellMm))
          : null;

      for (const group of landCover?.grouping.groups ?? []) {
        const polygons = regionPolygons.get(group.label);
        const region =
          polygons && capFloor
            ? BuildRegionSection(wasm, polygons, outlineMm)
            : null;

        if (!region || !capFloor) {
          continue;
        }

        scope.Track(region);

        const cap = BuildColorCap(wasm, region, body, capFloor);

        scope.Free(region);

        if (cap) {
          claims.push({
            role: group.types[0],
            cutter: scope.Track(cap.cutter),
            clearance: scope.Track(cap.clearance),
          });
          membersByRole.set(group.types[0], [...group.types]);
        }
      }

      // Roads: a flush inlay, the same top layer as a color cap
      const roadRegion =
        capFloor && roadsMm.length > 0
          ? BuildRoadFootprint(wasm, roadsMm, outlineMm)
          : null;

      if (roadRegion && capFloor) {
        scope.Track(roadRegion);

        const roadCap = BuildColorCap(wasm, roadRegion, body, capFloor);

        scope.Free(roadRegion);

        if (roadCap) {
          claims.push({
            role: 'roads',
            cutter: scope.Track(roadCap.cutter),
            clearance: scope.Track(roadCap.clearance),
          });
        }
      }

      if (capFloor) {
        scope.Free(capFloor);
      }

      const buildings = BuildBuildingsCutter(wasm, buildingsMm, sampler, {
        zScale: scale.zScale,
        cellMm,
        routeFootprint: footprint,
      });

      if (buildings) {
        buildingCount = buildings.count;
        claims.push({
          role: 'buildings',
          cutter: scope.Track(buildings.cutter),
          clearance: scope.Track(buildings.pocket),
        });
      }

      if (footprint) {
        claims.push({
          role: 'route',
          cutter: scope.Track(
            BuildSurfaceCutter(footprint, sampler, {
              bottomOffsetMm: -routeGeometry.embedMm,
              topOffsetMm: project.route.heightMm,
              cellMm,
            }),
          ),
        });
      }

      const assembled = AssembleParts(
        wasm,
        scope.Release(body),
        claims,
        outlineMm,
      );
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
        } else {
          CheckMagnetRoof(part.role, part.solid);
        }

        this.CheckPart(part.role, part.solid);
      }

      // Checked one by one first: a merged body has more than one shell
      const merged = MergePartsByFilament(
        wasm,
        scope,
        assembled.map((part) => ({
          role: part.role,
          members: membersByRole.get(part.role) ?? [part.role],
          solid: part.solid,
        })),
        (role) => PartFilament(role, project).id,
      );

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
    } finally {
      scope.Dispose();
    }

    const triangleCount = builtParts.reduce(
      (sum, part) => sum + part.mesh.triangleCount,
      0,
    );

    if (triangleCount > generationLimits.maxTriangles) {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        `Model has ${triangleCount} triangles (limit ${generationLimits.maxTriangles})`,
      );
    }

    const HasMember = (roles: readonly ModelPartRole[]): boolean =>
      builtParts.some((part) =>
        part.members.some((member) => roles.includes(member)),
      );
    const hasRoute = HasMember(['route']);
    const hasBuildings = HasMember(['buildings']);
    const hasRoads = HasMember(['roads']);
    const hasLandCover = HasMember(landCoverRoles);

    if (!hasRoute) {
      this.logger.warn(`Model ${modelId}: route left no printable part`);
    }

    if (buildingFeatures.length > 0 && !hasBuildings) {
      this.logger.warn(
        `Model ${modelId}: ${buildingFeatures.length} buildings left no printable part`,
      );
    }

    const base = this.baseMeshCache.Get(wasm, shape, sizeMm);
    const files = await this.WriteFiles(
      modelId,
      builtParts,
      base,
      AttributionText(hasLandCover, hasBuildings || hasRoads),
    );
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
      color: part.color.toLowerCase(),
      triangleCount: part.mesh.triangleCount,
      volumeMm3: Round(part.mesh.volume, 1),
    }));
    const elapsedMs = Date.now() - startedAt;

    this.logger.log(
      `Model ${modelId}: ${shape} ${sizeMm} mm, ${parts.length} parts, ${triangleCount} triangles, x${scale.exaggeration.toFixed(2)}, smoothing ${smoothingMeters.toFixed(1)} m, ${elapsedMs} ms`,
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
          ? { buildingCount: hasBuildings ? buildingCount : 0 }
          : {}),
        ...(roadsEnabled ? { roadCount: hasRoads ? roadsMm.length : 0 } : {}),
      },
    };
  }

  /**
   * Color labels of the grid nodes: terrain types grouped by filament, no
   * data resolved, then cleaned so every patch can print. Water patches that
   * are nearly level are flattened in `grid.heights` (only when water has its
   * own filament).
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
    const waterLabel = grouping.labelByType.water;
    const flattened =
      waterLabel === bodyLabel
        ? 0
        : FlattenWater(
            grid.heights,
            { ...layout, labels },
            waterLabel,
            landCoverGeometry.waterFlatRangeM,
          );

    this.logger.log(
      `Model ${modelId}: ${grouping.groups.length} color groups, ${flattened} water patches flattened`,
    );

    return { labels, grouping };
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
   * Write one STL per part, the base STL, the 3MF and the STL ZIP.
   * - The base stays separate: in the 3MF it is its own uncolored object
   *   beside the terrain piece (`plateGapMm` apart in +x); in the ZIP it is
   *   its own STL, centered like the standalone base file.
   * - The attribution goes into the 3MF description and an
   *   `ATTRIBUTION.txt` in the ZIP.
   * On a write error the model folder is removed.
   */
  private async WriteFiles(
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
    const terrainMaxX = Math.max(
      ...builtParts.map((part) => part.mesh.boundingBox.max[0]),
    );
    const threeMf = EncodeThreeMf(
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
      [
        {
          name: `Base (${base.info.widthMm} x ${base.info.depthMm} mm)`,
          vertProperties: base.mesh.vertProperties,
          triVerts: base.mesh.triVerts,
          numProp: base.mesh.numProp,
          numVert: base.mesh.numVert,
          offset: [
            terrainMaxX +
              baseGeometry.plateGapMm -
              base.mesh.boundingBox.min[0],
            0,
            0,
          ],
        },
      ],
    );
    const zip = EncodeStlZip(
      [
        ...builtParts.map((part, index) => ({
          name: ModelDownloadName(modelId, part.role, 'stl'),
          stl: stls[index],
        })),
        {
          name: ModelDownloadName(modelId, modelBaseRole, 'stl'),
          stl: baseStl,
        },
      ],
      { 'ATTRIBUTION.txt': `${attribution}\n` },
    );
    const outputs: Array<
      Omit<ModelFile, 'path' | 'bytes'> & { data: Uint8Array }
    > = [
      ...builtParts.map((part, index) => ({
        role: part.role,
        format: 'stl' as const,
        data: stls[index],
      })),
      { role: modelBaseRole, format: 'stl', data: baseStl },
      { role: 'model', format: '3mf', data: threeMf },
      { role: 'parts', format: 'zip', data: zip },
    ];

    try {
      const files: ModelFile[] = [];

      for (const output of outputs) {
        const saved = await this.storageService.WriteFile(
          ModelFilePath(modelId, output.role, output.format),
          output.data,
        );

        files.push({
          role: output.role,
          format: output.format,
          path: saved.relativePath,
          bytes: saved.bytes,
        });
      }

      return files;
    } catch (error) {
      await this.storageService
        .RemoveDir(`${storageAreas.models}/${modelId}`)
        .catch((removeError) => {
          this.logger.error(`Could not remove model ${modelId}`, removeError);
        });

      throw error;
    }
  }

  /**
   * Reject payloads that cannot be built. Throws INVALID_PAYLOAD, or
   * TOO_MANY_COLORS when the print needs more colors than the project allows.
   * When a terrain type has its own filament, the grid must carry its class
   * grid.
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
      InRange(project.route?.heightMm, 0.1, maxRouteHeightMm) &&
      colorsValid &&
      (!NeedsLandCover(colors) || IsClassGridRef(payload.grid)) &&
      buildingsValid &&
      roadsValid &&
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

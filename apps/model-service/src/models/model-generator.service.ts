import { Injectable, Logger } from '@nestjs/common';
import {
  BuildFrameOutlineMm,
  CountPrintColors,
  CreateRpcError,
  FilamentLabel,
  ModelDownloadName,
  ModelFilePath,
  StorageService,
  storageAreas,
} from '@app/common';
import {
  apiErrorCodes,
  colorLimits,
  colorSlots,
  filamentMaterials,
  frameShapes,
  frameSizesMm,
  generationLimits,
  hexColorPattern,
  projectSettingLimits,
  routeGeometry,
  type Filament,
  type GenerateModelPayload,
  type GenerateModelResult,
  type ModelFile,
  type ModelPart,
  type ModelPartRole,
  type ModelProjectConfig,
} from '@app/contracts';
import type { Manifold } from 'manifold-3d';
import {
  IsBuildingLayerRef,
  ProjectBuildingsMm,
  ReadBuildingLayer,
} from '../buildings/building-layer-reader.js';
import { BuildBuildingsCutter } from '../buildings/building-solids.js';
import { CountBadEdges } from '../export/mesh-check.js';
import { EncodeBinaryStl } from '../export/stl-writer.js';
import { EncodeStlZip } from '../export/stl-zip.js';
import { EncodeThreeMf } from '../export/threemf-writer.js';
import { ReadHeightGrid } from '../grid/grid-reader.js';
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
import { ComputeVerticalScale } from '../mesh/vertical-scale.js';
import { AssembleParts, type PartClaim } from '../parts/part-assembler.js';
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
};

/**
 * A finished part: its mesh, display color and 3MF name.
 */
interface BuiltPart {
  role: ModelPartRole;
  color: string;
  name: string;
  mesh: SolidMesh;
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
 * Data attribution written into the 3MF and the STL ZIP. The OSM line is
 * added only when the model has a buildings part.
 */
function AttributionText(hasBuildings: boolean): string {
  const lines = [
    'Elevation data: AWS Terrain Tiles (https://github.com/tilezen/joerd/blob/master/docs/attribution.md)',
  ];

  if (hasBuildings) {
    lines.push(
      'Building data © OpenStreetMap contributors, ODbL 1.0 (https://www.openstreetmap.org/copyright)',
    );
  }

  return lines.join('\n');
}

/**
 * Generates model files from a height grid, the route, the OSM buildings and
 * project settings: terrain body, a raised route part and a buildings part;
 * part STLs, a 3MF and an STL ZIP.
 */
@Injectable()
export class ModelGeneratorService {
  private readonly logger = new Logger(ModelGeneratorService.name);

  constructor(
    private readonly storageService: StorageService,
    private readonly manifoldService: ManifoldService,
  ) {}

  /**
   * Build the parts, check them, and write `models/<modelId>/`:
   * one `<role>.stl` per part, `model.3mf` and `parts.zip`.
   * The height range for exaggeration only counts terrain inside the outline.
   */
  async Generate(payload: GenerateModelPayload): Promise<GenerateModelResult> {
    const startedAt = Date.now();

    this.ValidatePayload(payload);

    const { project, grid: gridResult, modelId } = payload;
    const { shape, sizeMm } = project.frame;
    const buildingsEnabled = project.buildings.enabled;
    const [grid, routeCoordinates, buildingFeatures] = await Promise.all([
      ReadHeightGrid(this.storageService, gridResult),
      ReadStoredRoute(this.storageService, payload.route),
      buildingsEnabled && payload.buildings
        ? ReadBuildingLayer(this.storageService, payload.buildings, project)
        : Promise.resolve([]),
    ]);
    const outlineMm = BuildFrameOutlineMm(shape, sizeMm);
    const scaleMmPerMeter = sizeMm / project.area.sizeMeters;
    const cellMm = grid.cellMeters * scaleMmPerMeter;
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

      if (footprint) {
        scope.Track(footprint);
      }

      // Claim order sets the priority: route > buildings > body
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

      for (const part of assembled) {
        scope.Track(part.solid);
      }

      builtParts = assembled.map((part) => {
        this.CheckPart(part.role, part.solid);

        const filament = PartFilament(part.role, project);

        return {
          role: part.role,
          color: filament.hex,
          name: `${partNames[part.role]} - ${FilamentLabel(filament)}`,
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

    const hasRoute = builtParts.some((part) => part.role === 'route');
    const hasBuildings = builtParts.some((part) => part.role === 'buildings');

    if (!hasRoute) {
      this.logger.warn(`Model ${modelId}: route left no printable part`);
    }

    if (buildingFeatures.length > 0 && !hasBuildings) {
      this.logger.warn(
        `Model ${modelId}: ${buildingFeatures.length} buildings left no printable part`,
      );
    }

    const files = await this.WriteFiles(
      modelId,
      builtParts,
      AttributionText(hasBuildings),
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
      color: part.color.toLowerCase(),
      triangleCount: part.mesh.triangleCount,
      volumeMm3: Round(part.mesh.volume, 1),
    }));
    const elapsedMs = Date.now() - startedAt;

    this.logger.log(
      `Model ${modelId}: ${shape} ${sizeMm} mm, ${parts.length} parts, ${triangleCount} triangles, x${scale.exaggeration.toFixed(2)}, ${elapsedMs} ms`,
    );

    return {
      modelId,
      files,
      parts,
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
      },
    };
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
   * Write one STL per part, the 3MF and the STL ZIP. The attribution goes into
   * the 3MF description and an `ATTRIBUTION.txt` in the ZIP.
   * On a write error the model folder is removed.
   */
  private async WriteFiles(
    modelId: string,
    builtParts: BuiltPart[],
    attribution: string,
  ): Promise<ModelFile[]> {
    const stls = builtParts.map((part) =>
      EncodeBinaryStl(
        part.mesh.vertProperties,
        part.mesh.triVerts,
        part.mesh.numProp,
      ),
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
    );
    const zip = EncodeStlZip(
      builtParts.map((part, index) => ({
        name: ModelDownloadName(modelId, part.role, 'stl'),
        stl: stls[index],
      })),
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

    // With buildings on, a layer is required; off means no layer
    const buildingsValid =
      project?.buildings?.enabled === true
        ? IsBuildingLayerRef(payload.buildings)
        : project?.buildings?.enabled === false &&
          (payload.buildings === null || payload.buildings === undefined);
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
      buildingsValid &&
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

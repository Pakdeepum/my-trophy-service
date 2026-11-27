import { Injectable, Logger } from '@nestjs/common';
import {
  BuildFrameOutlineMm,
  CreateRpcError,
  StorageService,
  storageAreas,
} from '@app/common';
import {
  apiErrorCodes,
  frameShapes,
  frameSizesMm,
  type GenerateModelPayload,
  type GenerateModelResult,
  type ModelFile,
} from '@app/contracts';
import { CountBadEdges } from '../export/mesh-check.js';
import { EncodeBinaryStl } from '../export/stl-writer.js';
import { ReadHeightGrid } from '../grid/grid-reader.js';
import { ManifoldService } from '../manifold/manifold.service.js';
import { ComputeOutlineHeightRange } from '../mesh/outline-heights.js';
import { BuildTerrainSolid } from '../mesh/terrain-solid.js';
import { ComputeVerticalScale } from '../mesh/vertical-scale.js';

const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Round to a number of decimals.
 */
function Round(value: number, decimals: number): number {
  const factor = 10 ** decimals;

  return Math.round(value * factor) / factor;
}

/**
 * Generates model files from a height grid and project settings.
 * P3: all frame shapes, one body part, binary STL.
 */
@Injectable()
export class ModelGeneratorService {
  private readonly logger = new Logger(ModelGeneratorService.name);

  constructor(
    private readonly storageService: StorageService,
    private readonly manifoldService: ManifoldService,
  ) {}

  /**
   * Build the terrain solid, check it, and write `models/<modelId>/body.stl`.
   * The height range for exaggeration only counts terrain inside the outline.
   */
  async Generate(payload: GenerateModelPayload): Promise<GenerateModelResult> {
    const startedAt = Date.now();

    this.ValidatePayload(payload);

    const { project, grid: gridResult, modelId } = payload;
    const { shape, sizeMm } = project.frame;
    const grid = await ReadHeightGrid(this.storageService, gridResult);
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
    const solid = BuildTerrainSolid(
      this.manifoldService.GetToplevel(),
      grid,
      scale,
      outlineMm,
      cellMm,
    );
    const badEdges = CountBadEdges(solid.triVerts, solid.numVert);

    if (badEdges > 0) {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        `Mesh has ${badEdges} open or duplicated edges`,
      );
    }

    const stl = EncodeBinaryStl(
      solid.vertProperties,
      solid.triVerts,
      solid.numProp,
    );
    const saved = await this.storageService.WriteFile(
      `${storageAreas.models}/${modelId}/body.stl`,
      stl,
    );
    const files: ModelFile[] = [
      {
        role: 'body',
        format: 'stl',
        path: saved.relativePath,
        bytes: saved.bytes,
      },
    ];
    const { min, max } = solid.boundingBox;
    const elapsedMs = Date.now() - startedAt;

    this.logger.log(
      `Model ${modelId}: ${shape} ${sizeMm} mm, ${solid.triangleCount} triangles, x${scale.exaggeration.toFixed(2)}, ${elapsedMs} ms`,
    );

    return {
      modelId,
      files,
      triangleCount: solid.triangleCount,
      stats: {
        shape,
        sizeMm,
        widthMm: Round(max[0] - min[0], 2),
        depthMm: Round(max[1] - min[1], 2),
        cellMm: Round(cellMm, 3),
        exaggeration: Round(scale.exaggeration, 2),
        reliefMm: Round(scale.reliefMm, 2),
        heightMm: Round(max[2] - min[2], 2),
        minElevationM: Round(heightRange.minHeight, 1),
        maxElevationM: Round(heightRange.maxHeight, 1),
        elapsedMs,
      },
    };
  }

  /**
   * Reject payloads that cannot be built. Throws INVALID_PAYLOAD.
   */
  private ValidatePayload(payload: GenerateModelPayload): void {
    const project = payload?.project;
    const valid =
      typeof payload?.modelId === 'string' &&
      uuidV4Pattern.test(payload.modelId) &&
      (frameShapes as readonly unknown[]).includes(project?.frame?.shape) &&
      (frameSizesMm as readonly number[]).includes(project.frame.sizeMm) &&
      typeof project.area?.sizeMeters === 'number' &&
      project.area.sizeMeters > 0 &&
      typeof project.terrain?.minThicknessMm === 'number';

    if (!valid) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'Invalid model payload',
      );
    }
  }
}

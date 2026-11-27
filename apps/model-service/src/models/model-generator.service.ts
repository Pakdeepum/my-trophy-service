import { Injectable, Logger } from '@nestjs/common';
import { CreateRpcError, StorageService, storageAreas } from '@app/common';
import {
  apiErrorCodes,
  frameSizesMm,
  type GenerateModelPayload,
  type GenerateModelResult,
  type ModelFile,
} from '@app/contracts';
import { CountBadEdges } from '../export/mesh-check.js';
import { EncodeBinaryStl } from '../export/stl-writer.js';
import { ReadHeightGrid } from '../grid/grid-reader.js';
import { ManifoldService } from '../manifold/manifold.service.js';
import { BuildSquareTerrainSolid } from '../mesh/terrain-solid.js';
import { ComputeVerticalScale } from '../mesh/vertical-scale.js';

const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Generates model files from a height grid and project settings.
 * P2: square frame, one body part, binary STL.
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
   */
  async Generate(payload: GenerateModelPayload): Promise<GenerateModelResult> {
    const startedAt = Date.now();

    this.ValidatePayload(payload);

    const { project, grid: gridResult, modelId } = payload;
    const sizeMm = project.frame.sizeMm;
    const grid = await ReadHeightGrid(this.storageService, gridResult);
    const scale = ComputeVerticalScale({
      minHeight: grid.minHeight,
      maxHeight: grid.maxHeight,
      sizeMm,
      sizeMeters: project.area.sizeMeters,
      terrain: project.terrain,
    });
    const cellMm = grid.cellMeters * scale.scaleMmPerMeter;
    const solid = BuildSquareTerrainSolid(
      this.manifoldService.GetToplevel(),
      grid,
      scale,
      sizeMm,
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
    const elapsedMs = Date.now() - startedAt;

    this.logger.log(
      `Model ${modelId}: ${solid.triangleCount} triangles, ${sizeMm} mm, x${scale.exaggeration.toFixed(2)}, ${elapsedMs} ms`,
    );

    return {
      modelId,
      files,
      triangleCount: solid.triangleCount,
      stats: {
        sizeMm,
        cellMm: Math.round(cellMm * 1000) / 1000,
        exaggeration: Math.round(scale.exaggeration * 100) / 100,
        reliefMm: Math.round(scale.reliefMm * 100) / 100,
        heightMm: Math.round(scale.heightMm * 100) / 100,
        minElevationM: grid.minHeight,
        maxElevationM: grid.maxHeight,
        elapsedMs,
      },
    };
  }

  /**
   * Reject payloads P2 cannot build. Throws INVALID_PAYLOAD.
   */
  private ValidatePayload(payload: GenerateModelPayload): void {
    const project = payload?.project;
    const valid =
      typeof payload?.modelId === 'string' &&
      uuidV4Pattern.test(payload.modelId) &&
      project?.frame?.shape === 'square' &&
      (frameSizesMm as readonly number[]).includes(project.frame.sizeMm) &&
      typeof project.area?.sizeMeters === 'number' &&
      project.area.sizeMeters > 0 &&
      typeof project.terrain?.minThicknessMm === 'number';

    if (!valid) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'Invalid model payload (P2 supports square frames only)',
      );
    }
  }
}

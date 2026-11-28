import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CreateRpcError,
  IsErrnoCode,
  landmarkModelPathPattern,
  ManifoldService,
  StorageService,
} from '@app/common';
import {
  apiErrorCodes,
  modelPatterns,
  type InspectLandmarkModelPayload,
  type LandmarkModelInspection,
} from '@app/contracts';
import { InspectLandmarkModel } from './landmark-inspect.js';

/**
 * TCP handlers for landmark models (user-uploaded STL files).
 */
@Controller()
export class LandmarkModelController {
  constructor(
    private readonly storageService: StorageService,
    private readonly manifoldService: ManifoldService,
  ) {}

  /**
   * Check a saved landmark model STL (see `InspectLandmarkModel`). The path
   * must be a stored landmark model path.
   */
  @MessagePattern(modelPatterns.inspectLandmark)
  async Inspect(
    @Payload() payload: InspectLandmarkModelPayload,
  ): Promise<LandmarkModelInspection> {
    const path = typeof payload?.path === 'string' ? payload.path : '';

    if (!landmarkModelPathPattern.test(path)) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'path must be a stored landmark model path',
      );
    }

    let bytes: Buffer;

    try {
      bytes = await this.storageService.ReadFile(path);
    } catch (error) {
      if (IsErrnoCode(error, 'ENOENT')) {
        throw CreateRpcError(
          apiErrorCodes.notFound,
          `Landmark model file ${path} not found`,
        );
      }

      throw error;
    }

    return InspectLandmarkModel(this.manifoldService.GetToplevel(), bytes);
  }
}

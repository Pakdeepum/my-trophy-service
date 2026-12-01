import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CreateRpcError,
  landmarkModelPathPattern,
  ManifoldService,
  ObjectStorageService,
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
    private readonly objectStorage: ObjectStorageService,
    private readonly manifoldService: ManifoldService,
  ) {}

  /**
   * Check an uploaded landmark model STL in R2 (see `InspectLandmarkModel`).
   * The path must be a landmark model key (`Base/landmark-models/<uuid>.stl`).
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

    const bytes = await this.objectStorage.GetObjectOrNull(path);

    if (!bytes) {
      throw CreateRpcError(
        apiErrorCodes.notFound,
        `Landmark model file ${path} not found`,
      );
    }

    return InspectLandmarkModel(this.manifoldService.GetToplevel(), bytes);
  }
}

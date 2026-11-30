import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  modelPatterns,
  type BuildPlatePayload,
  type BuildPlateResult,
  type GenerateModelPayload,
  type GenerateModelResult,
  type ModelBundlePayload,
  type ModelBundleResult,
} from '@app/contracts';
import { PlateFilesService } from '../plate/plate-files.service.js';
import { ModelBundleService } from './model-bundle.service.js';
import { ModelGeneratorService } from './model-generator.service.js';

/**
 * TCP handlers for model generation, the nameplate files and the files
 * built at download.
 */
@Controller()
export class ModelController {
  constructor(
    private readonly modelGeneratorService: ModelGeneratorService,
    private readonly plateFilesService: PlateFilesService,
    private readonly modelBundleService: ModelBundleService,
  ) {}

  /**
   * Generate model files for a project.
   */
  @MessagePattern(modelPatterns.generate)
  Generate(
    @Payload() payload: GenerateModelPayload,
  ): Promise<GenerateModelResult> {
    return this.modelGeneratorService.Generate(payload);
  }

  /**
   * Build (or reuse) the nameplate files of a project.
   */
  @MessagePattern(modelPatterns.buildPlate)
  BuildPlate(@Payload() payload: BuildPlatePayload): Promise<BuildPlateResult> {
    return this.plateFilesService.Build(payload);
  }

  /**
   * Build (or reuse) a model file made at download: the STL ZIP with the
   * nameplate, or the GLB scene.
   */
  @MessagePattern(modelPatterns.bundle)
  Bundle(@Payload() payload: ModelBundlePayload): Promise<ModelBundleResult> {
    return this.modelBundleService.Bundle(payload);
  }
}

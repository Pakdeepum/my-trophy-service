import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  modelPatterns,
  type GenerateModelPayload,
  type GenerateModelResult,
} from '@app/contracts';
import { ModelGeneratorService } from './model-generator.service.js';

/**
 * TCP handlers for model generation.
 */
@Controller()
export class ModelController {
  constructor(private readonly modelGeneratorService: ModelGeneratorService) {}

  /**
   * Generate model files for a project.
   */
  @MessagePattern(modelPatterns.generate)
  Generate(
    @Payload() payload: GenerateModelPayload,
  ): Promise<GenerateModelResult> {
    return this.modelGeneratorService.Generate(payload);
  }
}

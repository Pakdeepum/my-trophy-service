import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  modelRecordPatterns,
  type ModelIdPayload,
  type ModelRecord,
  type ProjectModelsPayload,
  type SaveModelPayload,
} from '@app/contracts';
import { ModelsService } from './models.service.js';

/**
 * TCP handlers for model records.
 */
@Controller()
export class ModelsController {
  constructor(private readonly modelsService: ModelsService) {}

  /**
   * Save a generated model.
   */
  @MessagePattern(modelRecordPatterns.save)
  Save(@Payload() payload: SaveModelPayload): Promise<ModelRecord> {
    return this.modelsService.Save(payload);
  }

  /**
   * Models of a project, newest first.
   */
  @MessagePattern(modelRecordPatterns.findByProject)
  FindByProject(
    @Payload() payload: ProjectModelsPayload,
  ): Promise<ModelRecord[]> {
    return this.modelsService.FindByProject(payload);
  }

  /**
   * One model.
   */
  @MessagePattern(modelRecordPatterns.findById)
  FindById(@Payload() payload: ModelIdPayload): Promise<ModelRecord> {
    return this.modelsService.FindById(payload);
  }
}

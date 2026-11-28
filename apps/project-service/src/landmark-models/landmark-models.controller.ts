import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  landmarkModelPatterns,
  type CreateLandmarkModelPayload,
  type LandmarkModelIdPayload,
  type LandmarkModelRecord,
  type UpdateLandmarkModelPayload,
} from '@app/contracts';
import { LandmarkModelsService } from './landmark-models.service.js';

/**
 * TCP handlers for landmark models.
 */
@Controller()
export class LandmarkModelsController {
  constructor(private readonly landmarkModelsService: LandmarkModelsService) {}

  /**
   * Save a new landmark model (its file is already saved and checked).
   */
  @MessagePattern(landmarkModelPatterns.create)
  Create(
    @Payload() payload: CreateLandmarkModelPayload,
  ): Promise<LandmarkModelRecord> {
    return this.landmarkModelsService.Create(payload);
  }

  /**
   * Every landmark model, newest first.
   */
  @MessagePattern(landmarkModelPatterns.findAll)
  FindAll(): Promise<LandmarkModelRecord[]> {
    return this.landmarkModelsService.FindAll();
  }

  /**
   * One landmark model.
   */
  @MessagePattern(landmarkModelPatterns.findById)
  FindById(
    @Payload() payload: LandmarkModelIdPayload,
  ): Promise<LandmarkModelRecord> {
    return this.landmarkModelsService.FindById(payload);
  }

  /**
   * Change the fields or the file of a landmark model.
   */
  @MessagePattern(landmarkModelPatterns.update)
  Update(
    @Payload() payload: UpdateLandmarkModelPayload,
  ): Promise<LandmarkModelRecord> {
    return this.landmarkModelsService.Update(payload);
  }

  /**
   * Delete a landmark model and its file. Returns the deleted record.
   */
  @MessagePattern(landmarkModelPatterns.delete)
  Delete(
    @Payload() payload: LandmarkModelIdPayload,
  ): Promise<LandmarkModelRecord> {
    return this.landmarkModelsService.Delete(payload);
  }
}

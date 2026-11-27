import { Controller } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { filamentPatterns, type Filament } from '@app/contracts';
import { FilamentsService } from './filaments.service.js';

/**
 * TCP handlers for the filament catalog.
 */
@Controller()
export class FilamentsController {
  constructor(private readonly filamentsService: FilamentsService) {}

  /**
   * Get every catalog filament (the frontend hides unavailable ones).
   */
  @MessagePattern(filamentPatterns.findAll)
  FindAll(): Promise<Filament[]> {
    return this.filamentsService.FindAll();
  }
}

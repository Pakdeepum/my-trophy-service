import { Controller } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { wordingPatterns, type WordingMap } from '@app/contracts';
import { WordingsService } from './wordings.service.js';

/**
 * TCP handlers for UI wordings.
 */
@Controller()
export class WordingsController {
  constructor(private readonly wordingsService: WordingsService) {}

  /**
   * Get all wordings.
   */
  @MessagePattern(wordingPatterns.findAll)
  FindAll(): Promise<WordingMap> {
    return this.wordingsService.FindAll();
  }
}

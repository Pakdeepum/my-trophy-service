import { Controller, Get, Inject } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  serviceClients,
  wordingPatterns,
  type WordingMap,
} from '@app/contracts';
import { SendRpc } from '../rpc/send-rpc.js';

/**
 * REST endpoint for UI wordings.
 */
@Controller('wordings')
export class WordingsController {
  constructor(
    @Inject(serviceClients.project) private readonly projectClient: ClientProxy,
  ) {}

  /**
   * GET /api/wordings: `{ key: { th, en } }`.
   */
  @Get()
  FindAll(): Promise<WordingMap> {
    return SendRpc<WordingMap>(this.projectClient, wordingPatterns.findAll, {});
  }
}

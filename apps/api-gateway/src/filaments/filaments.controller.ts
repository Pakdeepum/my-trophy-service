import { Controller, Get, Inject } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  filamentPatterns,
  serviceClients,
  type Filament,
} from '@app/contracts';
import { SendRpc } from '../rpc/send-rpc.js';

/**
 * REST endpoint for the filament catalog.
 */
@Controller('filaments')
export class FilamentsController {
  constructor(
    @Inject(serviceClients.project) private readonly projectClient: ClientProxy,
  ) {}

  /**
   * GET /api/filaments: every catalog filament, including unavailable ones.
   */
  @Get()
  FindAll(): Promise<Filament[]> {
    return SendRpc<Filament[]>(this.projectClient, filamentPatterns.findAll, {});
  }
}

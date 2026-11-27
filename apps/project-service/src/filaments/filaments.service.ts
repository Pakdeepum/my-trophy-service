import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ResolveFromCwd } from '@app/common';
import type { Filament } from '@app/contracts';
import type { FilamentRepository } from '../persistence/filament-repository.js';
import { ReadJsonFile } from '../persistence/json-file-io.js';
import { repositoryTokens } from '../persistence/repository-tokens.js';
import { ParseFilaments } from './filament-catalog.js';

/**
 * Catalog of filaments sold in the market. On start, merges the committed
 * seed (`FILAMENTS_SEED_PATH`, default `seed/filaments.json`) into
 * `db/filaments.json`: new ids are added and seed entries replace stored
 * entries with the same id.
 */
@Injectable()
export class FilamentsService implements OnModuleInit {
  private readonly logger = new Logger(FilamentsService.name);

  constructor(
    @Inject(repositoryTokens.filament)
    private readonly filamentRepository: FilamentRepository,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Nest lifecycle hook: merge the seed into the stored catalog.
   */
  async onModuleInit(): Promise<void> {
    const seedPath = ResolveFromCwd(
      this.configService.get<string>('FILAMENTS_SEED_PATH') ??
        'seed/filaments.json',
    );
    const raw = await ReadJsonFile<unknown>(seedPath, null);

    if (raw === null) {
      this.logger.warn(`Filament seed not found at ${seedPath}`);

      return;
    }

    const { filaments, rejected } = ParseFilaments(raw);

    if (rejected.length > 0) {
      this.logger.warn(`Rejected seed filaments: ${rejected.join('; ')}`);
    }

    const result = await this.filamentRepository.MergeSeed(filaments);

    if (result.refused.length > 0) {
      this.logger.warn(
        `Seed may not change the material of ${result.refused.join(', ')}`,
      );
    }

    if (result.changed) {
      this.logger.log(
        `Filament catalog updated from the seed (${result.filaments.length} entries)`,
      );
    }
  }

  /**
   * All catalog entries, including ones no longer available.
   */
  FindAll(): Promise<Filament[]> {
    return this.filamentRepository.FindAll();
  }

  /**
   * The catalog by id.
   */
  async Catalog(): Promise<Map<string, Filament>> {
    const filaments = await this.filamentRepository.FindAll();

    return new Map(filaments.map((filament) => [filament.id, filament]));
  }
}

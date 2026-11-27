import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ResolveFromCwd } from '@app/common';
import type { WordingMap } from '@app/contracts';
import { ReadJsonFile } from '../persistence/json-file-io.js';
import { repositoryTokens } from '../persistence/repository-tokens.js';
import type { WordingRepository } from '../persistence/wording-repository.js';

/**
 * UI wordings. On start, merges missing keys from the committed seed file
 * (`WORDINGS_SEED_PATH`, default `seed/wordings.json`) into `db/wordings.json`.
 */
@Injectable()
export class WordingsService implements OnModuleInit {
  private readonly logger = new Logger(WordingsService.name);

  constructor(
    @Inject(repositoryTokens.wording)
    private readonly wordingRepository: WordingRepository,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Nest lifecycle hook: seed missing wording keys.
   */
  async onModuleInit(): Promise<void> {
    const seedPath = ResolveFromCwd(
      this.configService.get<string>('WORDINGS_SEED_PATH') ??
        'seed/wordings.json',
    );
    const seed = await ReadJsonFile<WordingMap | null>(seedPath, null);

    if (!seed) {
      this.logger.warn(`Wording seed not found at ${seedPath}`);

      return;
    }

    const added = await this.wordingRepository.MergeMissing(seed);

    if (added > 0) {
      this.logger.log(`Added ${added} wording keys from the seed`);
    }
  }

  /**
   * All wordings.
   */
  FindAll(): Promise<WordingMap> {
    return this.wordingRepository.FindAll();
  }
}

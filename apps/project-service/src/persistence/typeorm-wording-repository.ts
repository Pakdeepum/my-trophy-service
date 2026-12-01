import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { FormWordingEntity, notDeleted } from '@app/common';
import type { WordingMap } from '@app/contracts';
import type { WordingRepository } from './wording-repository.js';

/**
 * UI wordings in `form_wording`.
 */
@Injectable()
export class TypeOrmWordingRepository implements WordingRepository {
  private readonly logger = new Logger(TypeOrmWordingRepository.name);

  constructor(
    @InjectRepository(FormWordingEntity)
    private readonly wordingRepository: Repository<FormWordingEntity>,
  ) {}

  /**
   * Every wording as `{ key: { th, en } }`.
   */
  async FindAll(): Promise<WordingMap> {
    const rows = await this.wordingRepository.find({ where: notDeleted });

    return Object.fromEntries(
      rows.map((row) => [row.wordingKey, { th: row.textTh, en: row.textEn }]),
    );
  }

  /**
   * Add the seed keys that are missing, in one statement
   * (`on conflict do nothing`), so values changed in the database are never
   * overwritten and two instances starting together do not clash. An entry
   * without a `th` and an `en` text is skipped. Returns the number added.
   */
  async MergeMissing(seed: WordingMap): Promise<number> {
    const rows: Pick<FormWordingEntity, 'wordingKey' | 'textTh' | 'textEn'>[] =
      [];

    for (const [key, entry] of Object.entries(seed)) {
      if (typeof entry?.th !== 'string' || typeof entry?.en !== 'string') {
        this.logger.warn(`Seed wording ${key} has no th and en text; skipped`);
        continue;
      }

      rows.push({ wordingKey: key, textTh: entry.th, textEn: entry.en });
    }

    if (rows.length === 0) {
      return 0;
    }

    const result = await this.wordingRepository
      .createQueryBuilder()
      .insert()
      .into(FormWordingEntity)
      .values(rows)
      .orIgnore()
      .returning('id')
      .execute();

    return Array.isArray(result.raw) ? result.raw.length : 0;
  }
}

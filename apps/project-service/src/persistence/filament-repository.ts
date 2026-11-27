import { Logger } from '@nestjs/common';
import type { Filament } from '@app/contracts';
import {
  MergeFilaments,
  ParseFilaments,
  type FilamentMergeResult,
} from '../filaments/filament-catalog.js';
import {
  ReadJsonFile,
  RunSerialized,
  WriteJsonAtomic,
} from './json-file-io.js';

/**
 * Data access for the filament catalog.
 */
export interface FilamentRepository {
  FindAll(): Promise<Filament[]>;
  MergeSeed(seed: Filament[]): Promise<FilamentMergeResult>;
}

/**
 * Filament catalog backed by one JSON array file. Invalid rows are skipped
 * on read (and logged), so a hand edit cannot break project reads.
 */
export class JsonFilamentRepository implements FilamentRepository {
  private readonly logger = new Logger(JsonFilamentRepository.name);

  constructor(private readonly filePath: string) {}

  /**
   * All valid catalog entries, in file order.
   */
  async FindAll(): Promise<Filament[]> {
    const raw = await ReadJsonFile<unknown>(this.filePath, []);
    const { filaments, rejected } = ParseFilaments(raw);

    if (rejected.length > 0) {
      this.logger.warn(
        `Skipped ${rejected.length} filament rows in ${this.filePath}: ${rejected.join('; ')}`,
      );
    }

    return filaments;
  }

  /**
   * Merge seed entries into the file (see `MergeFilaments`). Writes only
   * when something changed.
   */
  MergeSeed(seed: Filament[]): Promise<FilamentMergeResult> {
    return RunSerialized(this.filePath, async () => {
      const result = MergeFilaments(seed, await this.FindAll());

      if (result.changed) {
        await WriteJsonAtomic(this.filePath, result.filaments);
      }

      return result;
    });
  }
}

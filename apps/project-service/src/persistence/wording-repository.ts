import type { WordingMap } from '@app/contracts';
import {
  ReadJsonFile,
  RunSerialized,
  WriteJsonAtomic,
} from './json-file-io.js';

/**
 * Data access for UI wordings (`{ key: { th, en } }`).
 */
export interface WordingRepository {
  FindAll(): Promise<WordingMap>;
  MergeMissing(seed: WordingMap): Promise<number>;
}

/**
 * Wording repository backed by one JSON object file.
 */
export class JsonWordingRepository implements WordingRepository {
  constructor(private readonly filePath: string) {}

  /**
   * Read all wordings. The file must hold a JSON object.
   */
  async FindAll(): Promise<WordingMap> {
    const data = await ReadJsonFile<unknown>(this.filePath, {});

    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw new Error(`Expected a JSON object in ${this.filePath}`);
    }

    return data as WordingMap;
  }

  /**
   * Add seed keys that are missing. Existing values are never overwritten.
   * Writes only when at least one key was added. Returns the number added.
   */
  MergeMissing(seed: WordingMap): Promise<number> {
    return RunSerialized(this.filePath, async () => {
      const current = await this.FindAll();
      let added = 0;

      for (const [key, entry] of Object.entries(seed)) {
        if (!Object.hasOwn(current, key)) {
          current[key] = entry;
          added++;
        }
      }

      if (added > 0) {
        await WriteJsonAtomic(this.filePath, current);
      }

      return added;
    });
  }
}

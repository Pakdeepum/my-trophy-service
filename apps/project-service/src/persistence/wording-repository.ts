import type { WordingMap } from '@app/contracts';

/**
 * Data access for UI wordings (`{ key: { th, en } }`).
 */
export interface WordingRepository {
  FindAll(): Promise<WordingMap>;
  MergeMissing(seed: WordingMap): Promise<number>;
}

import type { Filament } from '@app/contracts';
import type { FilamentMergeResult } from '../filaments/filament-catalog.js';

/**
 * Data access for the filament catalog.
 */
export interface FilamentRepository {
  FindAll(): Promise<Filament[]>;
  MergeSeed(seed: Filament[]): Promise<FilamentMergeResult>;
}

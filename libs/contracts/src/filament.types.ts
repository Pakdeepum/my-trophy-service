import type { FilamentMaterial } from './domain.js';

/**
 * One filament sold in the market (`db/filaments.json`, seeded from
 * `seed/filaments.json`). `group` is the product line, e.g. `PLA Basic`.
 * `available: false` hides it from the picker; projects that use it keep it.
 */
export interface Filament {
  id: string;
  brand: string;
  group: string;
  material: FilamentMaterial;
  name: string;
  code?: string;
  hex: string;
  available?: boolean;
}

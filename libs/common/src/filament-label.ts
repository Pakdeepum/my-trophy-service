import type { Filament } from '@app/contracts';

/**
 * Full name of a filament, e.g. `Bambu Lab PLA Basic Beige (10201)`. Used as
 * the part name in the 3MF, so the user knows which spool to load.
 */
export function FilamentLabel(filament: Filament): string {
  const label = `${filament.brand} ${filament.group} ${filament.name}`;

  return filament.code ? `${label} (${filament.code})` : label;
}

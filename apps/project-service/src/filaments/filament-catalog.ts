import {
  filamentIdMaxLength,
  filamentIdPattern,
  filamentMaterials,
  hexColorPattern,
  type Filament,
} from '@app/contracts';

const filamentKeys = [
  'id',
  'brand',
  'group',
  'material',
  'name',
  'code',
  'hex',
  'available',
];
const maxTextLength = 60;
const codePattern = /^[A-Za-z0-9-]{1,20}$/;

/**
 * Valid catalog entries plus one message per rejected entry.
 */
export interface ParsedFilaments {
  filaments: Filament[];
  rejected: string[];
}

/**
 * Result of merging the seed into the stored catalog. `refused` lists seed
 * entries that tried to change the material of an existing id.
 */
export interface FilamentMergeResult {
  filaments: Filament[];
  changed: boolean;
  refused: string[];
}

/**
 * True for a non-empty string of at most `maxTextLength` characters.
 */
function IsText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maxTextLength
  );
}

/**
 * One catalog entry with its hex in lowercase, or the reason it is invalid.
 */
function ParseFilament(value: unknown): Filament | string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'not an object';
  }

  const entry = value as Record<string, unknown>;
  const unknownKey = Object.keys(entry).find(
    (key) => !filamentKeys.includes(key),
  );

  if (unknownKey) {
    return `unknown key ${unknownKey}`;
  }

  const { id, brand, group, material, name, code, hex, available } = entry;
  const valid =
    typeof id === 'string' &&
    id.length <= filamentIdMaxLength &&
    filamentIdPattern.test(id) &&
    IsText(brand) &&
    IsText(group) &&
    IsText(name) &&
    (filamentMaterials as readonly unknown[]).includes(material) &&
    (code === undefined ||
      (typeof code === 'string' && codePattern.test(code))) &&
    typeof hex === 'string' &&
    hexColorPattern.test(hex) &&
    (available === undefined || typeof available === 'boolean');

  if (!valid) {
    return `invalid entry ${typeof id === 'string' ? id : '(no id)'}`;
  }

  return {
    id,
    brand,
    group,
    material: material as Filament['material'],
    name,
    ...(code === undefined ? {} : { code }),
    hex: hex.toLowerCase(),
    ...(available === undefined ? {} : { available }),
  };
}

/**
 * Check a catalog file (seed or db). Invalid entries and later duplicates
 * are left out and reported, so one bad entry never blocks the service.
 */
export function ParseFilaments(raw: unknown): ParsedFilaments {
  if (!Array.isArray(raw)) {
    return { filaments: [], rejected: ['catalog is not a JSON array'] };
  }

  const filaments: Filament[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();

  for (const [index, value] of raw.entries()) {
    const parsed = ParseFilament(value);

    if (typeof parsed === 'string') {
      rejected.push(`#${index}: ${parsed}`);
      continue;
    }

    if (seen.has(parsed.id)) {
      rejected.push(`#${index}: duplicate id ${parsed.id}`);
      continue;
    }

    seen.add(parsed.id);
    filaments.push(parsed);
  }

  return { filaments, rejected };
}

/**
 * Merge the seed into the stored catalog. New ids are added; an id in both
 * takes the seed entry (so a corrected hex or name reaches every machine),
 * unless the seed changes its material, which is refused. Ids only in the
 * stored catalog stay, because projects may still use them.
 */
export function MergeFilaments(
  seed: Filament[],
  current: Filament[],
): FilamentMergeResult {
  const seedById = new Map(seed.map((filament) => [filament.id, filament]));
  const currentIds = new Set(current.map((filament) => filament.id));
  const refused: string[] = [];
  const merged = current.map((filament) => {
    const update = seedById.get(filament.id);

    if (!update) {
      return filament;
    }

    if (update.material !== filament.material) {
      refused.push(filament.id);

      return filament;
    }

    return update;
  });

  merged.push(...seed.filter((filament) => !currentIds.has(filament.id)));

  return {
    filaments: merged,
    changed: JSON.stringify(merged) !== JSON.stringify(current),
    refused,
  };
}

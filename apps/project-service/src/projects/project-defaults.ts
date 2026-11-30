import { FitFrameArea } from '@app/common';
import {
  buildingModes,
  colorLimits,
  colorSlots,
  filamentMaterials,
  generationLimits,
  nozzleSizesMm,
  type Bbox,
  type BuildingMode,
  type ColorLimit,
  type Filament,
  type FilamentMaterial,
  type NozzleMm,
  type ProjectColors,
  type ProjectRecord,
  type SlotFilaments,
} from '@app/contracts';

/**
 * Input for building a new project record with default settings.
 */
export interface DefaultProjectInput {
  id: string;
  name: string;
  gpxFileId: string;
  bbox: Bbox;
  now: string;
}

/**
 * Default filament per role. Every land type uses the land filament.
 */
interface DefaultFilamentRoles {
  land: string;
  water: string;
  route: string;
  buildings: string;
  roads: string;
  base: string;
  plate: string;
  plateText: string;
}

const defaultPaddingPct = 10;
const defaultRouteWidthMm = 0.8;
const defaultMaterial: FilamentMaterial = 'pla';
const defaultColorLimit: ColorLimit = 4;

// New projects start with buildings off; rows stored before the toggle existed read as on
const defaultBuildingsEnabled = false;
const legacyBuildingsEnabled = true;

// New projects show landmarks; rows stored before the mode existed keep every building
const defaultBuildingMode: BuildingMode = 'landmarks';
const legacyBuildingMode: BuildingMode = 'cityBlocks';

// Roads start off, also on rows stored before the toggle existed
const defaultRoadsEnabled = false;

// The common nozzle, also on rows stored before the setting existed
const defaultNozzleMm: NozzleMm = 0.4;

/**
 * Default filaments per material. A new project prints 3 filaments (land,
 * water, route); buildings and roads share a 4th, so turning both on stays
 * within the 4-color limit. The nameplate is black with white letters.
 * Every id must exist in `seed/filaments.json`.
 */
export const defaultFilamentIds: Record<
  FilamentMaterial,
  DefaultFilamentRoles
> = {
  pla: {
    land: 'bambu-pla-basic-beige',
    water: 'bambu-pla-basic-blue',
    route: 'bambu-pla-basic-red',
    buildings: 'bambu-pla-basic-light-gray',
    roads: 'bambu-pla-basic-light-gray',
    base: 'bambu-pla-basic-black',
    plate: 'bambu-pla-basic-black',
    plateText: 'bambu-pla-basic-jade-white',
  },
  petg: {
    land: 'bambu-petg-hf-cream',
    water: 'bambu-petg-hf-blue',
    route: 'bambu-petg-hf-red',
    buildings: 'bambu-petg-hf-gray',
    roads: 'bambu-petg-hf-gray',
    base: 'bambu-petg-hf-black',
    plate: 'bambu-petg-hf-black',
    plateText: 'bambu-petg-hf-white',
  },
};

/**
 * Default filament of every slot for a material.
 */
export function DefaultSlotFilaments(
  material: FilamentMaterial,
): SlotFilaments {
  const ids = defaultFilamentIds[material];

  return {
    terrain: ids.land,
    water: ids.water,
    forest: ids.land,
    green: ids.land,
    urban: ids.land,
    snow: ids.land,
    route: ids.route,
    buildings: ids.buildings,
    roads: ids.roads,
    base: ids.base,
    plate: ids.plate,
    plateText: ids.plateText,
  };
}

/**
 * Build a new project with default settings. The area auto-fits the route
 * bbox plus padding. Buildings (landmarks mode) and roads start off; the
 * nozzle is 0.4 mm; colors are the PLA defaults.
 */
export function BuildDefaultProject(input: DefaultProjectInput): ProjectRecord {
  return {
    id: input.id,
    name: input.name,
    gpxFileId: input.gpxFileId,
    area: FitFrameArea({
      bbox: input.bbox,
      shape: 'square',
      paddingPct: defaultPaddingPct,
    }),
    frame: { shape: 'square', sizeMm: 100 },
    terrain: {
      exaggerationMode: 'auto',
      exaggeration: 1,
      targetReliefMm: 20,
      minThicknessMm: generationLimits.minThicknessMm,
      cellMm: 0.4,
    },
    route: { widthMm: defaultRouteWidthMm },
    buildings: { enabled: defaultBuildingsEnabled, mode: defaultBuildingMode },
    roads: { enabled: defaultRoadsEnabled },
    print: { nozzleMm: defaultNozzleMm },
    colors: {
      material: defaultMaterial,
      filaments: DefaultSlotFilaments(defaultMaterial),
      maxColors: defaultColorLimit,
    },
    plate: { lines: [] },
    createdAt: input.now,
    updatedAt: input.now,
  };
}

/**
 * Fill settings added after a project was stored, so old rows read like new
 * ones: the buildings toggle (on for old rows), the building mode (city
 * blocks for old rows), the roads toggle (off), the nozzle (0.4 mm), the
 * material (PLA), the color limit (4), a catalog filament per slot (the
 * nameplate slots added later get black and white), and the nameplate text
 * (none). A slot whose stored id is not
 * in the catalog with the project's material gets that slot's default; rows
 * with hex colors from before the catalog therefore read as the defaults.
 * The old `route.heightMm` is dropped (the height is a constant now).
 * Nothing is written back here; the next update stores the result.
 */
export function WithProjectDefaults(
  project: ProjectRecord,
  catalog: ReadonlyMap<string, Filament>,
): ProjectRecord {
  const stored = project as Omit<
    ProjectRecord,
    'buildings' | 'roads' | 'print' | 'colors' | 'plate'
  > & {
    buildings?: { enabled?: unknown; mode?: unknown };
    roads?: { enabled?: unknown };
    print?: { nozzleMm?: unknown };
    plate?: { lines?: unknown };
    colors?: {
      material?: unknown;
      filaments?: Record<string, unknown>;
      maxColors?: unknown;
    };
  };
  const storedColors = stored.colors;
  const material = (filamentMaterials as readonly unknown[]).includes(
    storedColors?.material,
  )
    ? (storedColors?.material as FilamentMaterial)
    : defaultMaterial;
  const defaults = DefaultSlotFilaments(material);
  const filaments = { ...defaults };

  for (const slot of colorSlots) {
    const id = storedColors?.filaments?.[slot];
    const filament = typeof id === 'string' ? catalog.get(id) : undefined;

    if (filament && filament.material === material) {
      filaments[slot] = filament.id;
    }
  }

  const colors: ProjectColors = {
    material,
    filaments,
    maxColors: (colorLimits as readonly unknown[]).includes(
      storedColors?.maxColors,
    )
      ? (storedColors?.maxColors as ColorLimit)
      : defaultColorLimit,
  };

  return {
    ...project,
    route: { widthMm: project.route.widthMm },
    buildings: {
      enabled:
        typeof stored.buildings?.enabled === 'boolean'
          ? stored.buildings.enabled
          : legacyBuildingsEnabled,
      mode: (buildingModes as readonly unknown[]).includes(
        stored.buildings?.mode,
      )
        ? (stored.buildings?.mode as BuildingMode)
        : legacyBuildingMode,
    },
    roads: {
      enabled:
        typeof stored.roads?.enabled === 'boolean'
          ? stored.roads.enabled
          : defaultRoadsEnabled,
    },
    print: {
      nozzleMm: (nozzleSizesMm as readonly unknown[]).includes(
        stored.print?.nozzleMm,
      )
        ? (stored.print?.nozzleMm as NozzleMm)
        : defaultNozzleMm,
    },
    colors,
    plate: {
      lines: Array.isArray(stored.plate?.lines)
        ? stored.plate.lines.filter(
            (line): line is string => typeof line === 'string',
          )
        : [],
    },
  };
}

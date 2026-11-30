import {
  colorSlots,
  type BuildingMode,
  type Filament,
  type NozzleMm,
  type ProjectArea,
  type ProjectColors,
  type ProjectFrame,
  type ProjectRouteSettings,
  type ProjectTerrainSettings,
  type SlotPalette,
} from '@app/contracts';
import { ComputeModelConfigHash, PlanGridResolution } from './model-plan.js';

const area: ProjectArea = {
  centerLat: 18.79,
  centerLon: 98.98,
  sizeMeters: 1621,
  paddingPct: 10,
};
const frame: ProjectFrame = { shape: 'square', sizeMm: 100 };
const terrain: ProjectTerrainSettings = {
  exaggerationMode: 'auto',
  exaggeration: 1,
  targetReliefMm: 20,
  minThicknessMm: 5.5,
  cellMm: 0.4,
};
const route: ProjectRouteSettings = { widthMm: 1.2 };

/**
 * A test PLA filament.
 */
function Pla(name: string, hex: string): Filament {
  return {
    id: `test-pla-${name.toLowerCase()}`,
    brand: 'Test',
    group: 'PLA',
    material: 'pla',
    name,
    hex,
  };
}

const land = Pla('Beige', '#f7e6de');
const blue = Pla('Blue', '#0056b8');
const red = Pla('Red', '#c12e1f');
const gray = Pla('Gray', '#d1d3d5');
const black = Pla('Black', '#000000');
const green = Pla('Green', '#3f8e43');
const palette: SlotPalette = {
  terrain: land,
  water: blue,
  forest: land,
  green: land,
  urban: land,
  snow: land,
  route: red,
  buildings: gray,
  roads: gray,
  base: black,
  plate: black,
  plateText: Pla('Jade White', '#ffffff'),
};

/**
 * Project colors that match a palette.
 */
function ColorsOf(slots: SlotPalette): ProjectColors {
  const filaments = Object.fromEntries(
    colorSlots.map((slot) => [slot, slots[slot].id]),
  ) as ProjectColors['filaments'];

  return { material: 'pla', filaments, maxColors: 4 };
}

const project = {
  area,
  frame,
  terrain,
  route,
  buildings: { enabled: true, mode: 'landmarks' as BuildingMode },
  roads: { enabled: false },
  print: { nozzleMm: 0.4 as NozzleMm },
  colors: ColorsOf(palette),
  palette,
};

/**
 * Hash of the test project with some slots changed.
 */
function HashWith(
  slots: Partial<SlotPalette>,
  enabled = true,
  mode: BuildingMode = 'landmarks',
  nozzleMm: NozzleMm = 0.4,
): string {
  const changed = { ...palette, ...slots };

  return ComputeModelConfigHash({
    ...project,
    buildings: { enabled, mode },
    print: { nozzleMm },
    colors: ColorsOf(changed),
    palette: changed,
  });
}

describe('PlanGridResolution', () => {
  it('keeps 0.4 mm cells at 100 mm', () => {
    const result = PlanGridResolution({
      sizeMm: 100,
      sizeMeters: 1000,
      cellMm: 0.4,
    });

    expect(result.cellMm).toBe(0.4);
    expect(result.scaleMmPerMeter).toBe(0.1);
    expect(result.cellMeters).toBeCloseTo(4);
  });

  it('raises the cell size to 0.5 mm at 150 mm', () => {
    expect(
      PlanGridResolution({ sizeMm: 150, sizeMeters: 1000, cellMm: 0.4 }).cellMm,
    ).toBe(0.5);
  });

  it('keeps at most 300 cells per side at 200 mm', () => {
    expect(
      PlanGridResolution({ sizeMm: 200, sizeMeters: 1000, cellMm: 0.4 }).cellMm,
    ).toBeCloseTo(200 / 300, 6);
  });
});

describe('ComputeModelConfigHash', () => {
  it('is stable and changes with the frame', () => {
    const first = ComputeModelConfigHash(project);
    const second = ComputeModelConfigHash({ ...project, area: { ...area } });
    const other = ComputeModelConfigHash({
      ...project,
      frame: { shape: 'square', sizeMm: 150 },
    });

    expect(first).toHaveLength(16);
    expect(second).toBe(first);
    expect(other).not.toBe(first);
  });

  it('changes with the route width and printed filaments', () => {
    const first = ComputeModelConfigHash(project);

    expect(
      ComputeModelConfigHash({ ...project, route: { ...route, widthMm: 0.4 } }),
    ).not.toBe(first);
    expect(HashWith({ route: blue })).not.toBe(first);
    expect(HashWith({ forest: green })).not.toBe(first);
  });

  it('changes when a used filament gets a new hex or name in the catalog', () => {
    const first = ComputeModelConfigHash(project);

    expect(HashWith({ water: { ...blue, hex: '#0057b9' } })).not.toBe(first);
    expect(HashWith({ water: { ...blue, name: 'Ocean Blue' } })).not.toBe(
      first,
    );
  });

  it('changes with the material', () => {
    expect(
      ComputeModelConfigHash({
        ...project,
        colors: { ...project.colors, material: 'petg' },
      }),
    ).not.toBe(ComputeModelConfigHash(project));
  });

  it('ignores the base filament and the color limit', () => {
    const first = ComputeModelConfigHash(project);

    expect(HashWith({ base: gray })).toBe(first);
    expect(
      ComputeModelConfigHash({
        ...project,
        colors: { ...project.colors, maxColors: 7 },
      }),
    ).toBe(first);
  });

  it('changes with the buildings toggle, and with the building filament only while on', () => {
    const on = HashWith({});
    const off = HashWith({}, false);

    expect(off).not.toBe(on);
    expect(HashWith({ buildings: black })).not.toBe(on);
    expect(HashWith({ buildings: black }, false)).toBe(off);
  });

  it('changes with the building mode only while buildings are on', () => {
    expect(HashWith({}, true, 'cityBlocks')).not.toBe(HashWith({}));
    expect(HashWith({}, false, 'cityBlocks')).toBe(HashWith({}, false));
  });

  it('changes with the nozzle only while buildings are on', () => {
    expect(HashWith({}, true, 'landmarks', 0.2)).not.toBe(HashWith({}));
    expect(HashWith({}, false, 'landmarks', 0.2)).toBe(HashWith({}, false));
  });

  it('changes with the roads toggle, and with the road filament only while on', () => {
    const RoadsHash = (slots: Partial<SlotPalette>, enabled: boolean) => {
      const changed = { ...palette, ...slots };

      return ComputeModelConfigHash({
        ...project,
        roads: { enabled },
        colors: ColorsOf(changed),
        palette: changed,
      });
    };
    const off = RoadsHash({}, false);
    const on = RoadsHash({}, true);

    expect(on).not.toBe(off);
    expect(RoadsHash({ roads: black }, true)).not.toBe(on);
    expect(RoadsHash({ roads: black }, false)).toBe(off);
  });
});

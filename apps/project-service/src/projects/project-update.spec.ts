import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CountPrintColors } from '@app/common';
import {
  colorSlots,
  type Bbox,
  type Filament,
  type ProjectRecord,
} from '@app/contracts';
import { ParseFilaments } from '../filaments/filament-catalog.js';
import {
  BuildDefaultProject,
  DefaultSlotFilaments,
  WithProjectDefaults,
} from './project-defaults.js';
import {
  ApplyProjectChanges,
  FilamentChangeError,
  ValidateProjectChanges,
  WorsensColorLimit,
} from './project-update.js';

const bbox: Bbox = [98.9805, 18.7835, 98.9945, 18.7955];
const now = '2026-11-27T10:00:00.000Z';
const seedFilaments = ParseFilaments(
  JSON.parse(
    readFileSync(path.join(process.cwd(), 'seed', 'filaments.json'), 'utf8'),
  ),
).filaments;
const catalog = new Map(
  seedFilaments.map((filament) => [filament.id, filament]),
);

/**
 * A default project for the sample route.
 */
function Project(): ProjectRecord {
  return BuildDefaultProject({
    id: 'p1',
    name: 'Moat',
    gpxFileId: 'g1',
    bbox,
    now: '2026-11-27T09:00:00.000Z',
  });
}

/**
 * Apply changes to a project with the committed catalog.
 */
function Apply(
  project: ProjectRecord,
  changes: Parameters<typeof ApplyProjectChanges>[2],
  filaments: ReadonlyMap<string, Filament> = catalog,
): ProjectRecord {
  return ApplyProjectChanges(project, bbox, changes, now, filaments);
}

describe('ValidateProjectChanges', () => {
  it.each([
    { frame: { shape: 'circle' } },
    { frame: { sizeMm: 150 } },
    { area: { paddingPct: 0 } },
    { area: { paddingPct: 100 } },
    { terrain: { exaggerationMode: 'manual', exaggeration: 3.5 } },
    { route: { widthMm: 0.4 } },
    { route: { widthMm: 2 } },
    { route: { widthMm: 0.7 } },
    { buildings: { enabled: false } },
    { buildings: { mode: 'cityBlocks' } },
    { buildings: { enabled: true, mode: 'landmarks' as const } },
    { roads: { enabled: true } },
    { print: { nozzleMm: 0.2 } },
    { print: { nozzleMm: 0.4 } },
    { colors: { filaments: { roads: 'bambu-pla-basic-black' } } },
    { colors: { material: 'petg' } },
    { colors: { filaments: { forest: 'bambu-pla-basic-mistletoe-green' } } },
    { colors: { filaments: { base: 'any-id' }, maxColors: 7 } },
  ])('accepts %j', (changes) => {
    expect(ValidateProjectChanges(changes)).toBe(true);
  });

  it.each([
    {},
    { frame: {} },
    { frame: { shape: 'star' } },
    { frame: { sizeMm: 120 } },
    { area: { paddingPct: -1 } },
    { area: { paddingPct: 101 } },
    { area: { paddingPct: 10.5 } },
    { terrain: { exaggeration: 0 } },
    { terrain: { exaggeration: 25 } },
    { terrain: { exaggeration: '2' } },
    { frame: [] },
    { route: {} },
    { route: { widthMm: 0.3 } },
    { route: { widthMm: 2.1 } },
    { route: { widthMm: 0.85 } },
    { route: { widthMm: '1' } },
    { route: { heightMm: 1 } },
    { buildings: {} },
    { buildings: { enabled: 'yes' } },
    { buildings: { enabled: true, color: '#fff' } },
    { buildings: { mode: 'blocks' } },
    { buildings: { mode: null } },
    { roads: {} },
    { roads: { enabled: 1 } },
    { roads: { enabled: true, classes: ['motorway'] } },
    { print: {} },
    { print: { nozzleMm: 0.6 } },
    { print: { nozzleMm: '0.4' } },
    { print: { nozzleMm: 0.4, layerMm: 0.2 } },
    { colors: {} },
    { colors: { filaments: {} } },
    { colors: { buildingColor: '#ffffff' } },
    { colors: { filaments: { vegetation: 'bambu-pla-basic-red' } } },
    { colors: { filaments: { water: 'Not An Id' } } },
    { colors: { filaments: { water: 'a'.repeat(65) } } },
    { colors: { material: 'abs' } },
    { colors: { maxColors: 5 } },
    null,
  ])('rejects %j', (changes) => {
    expect(ValidateProjectChanges(changes)).toBe(false);
  });
});

describe('ApplyProjectChanges', () => {
  it('refits the area when the shape changes', () => {
    const project = Project();
    const changed = Apply(project, { frame: { shape: 'circle' } });

    expect(changed.frame.shape).toBe('circle');
    expect(changed.area.sizeMeters).toBeGreaterThan(project.area.sizeMeters);
    expect(changed.updatedAt).toBe(now);
  });

  it('refits the area when the padding changes', () => {
    const project = Project();
    const changed = Apply(project, { area: { paddingPct: 50 } });

    expect(changed.area.paddingPct).toBe(50);
    expect(changed.area.sizeMeters).toBeGreaterThan(project.area.sizeMeters);
  });

  it('keeps the area for a size-only change and merges terrain', () => {
    const project = Project();
    const changed = Apply(project, {
      frame: { sizeMm: 150 },
      terrain: { exaggerationMode: 'manual', exaggeration: 3 },
    });

    expect(changed.area).toEqual(project.area);
    expect(changed.frame).toEqual({ shape: 'square', sizeMm: 150 });
    expect(changed.terrain.exaggeration).toBe(3);
    expect(changed.terrain.targetReliefMm).toBe(20);
  });
});

describe('route width', () => {
  it('merges the width and does not refit the area', () => {
    const project = Project();
    const changed = Apply(project, {
      route: { widthMm: 0.30000000000000004 + 0.1 },
    });

    expect(changed.route).toEqual({ widthMm: 0.4 });
    expect(changed.area).toBe(project.area);
  });

  it('starts new projects at 0.8 mm', () => {
    expect(Project().route).toEqual({ widthMm: 0.8 });
  });
});

describe('buildings', () => {
  it('starts new projects with buildings off, in landmarks mode', () => {
    expect(Project().buildings).toEqual({ enabled: false, mode: 'landmarks' });
  });

  it('merges the toggle and does not refit the area', () => {
    const project = Project();
    const changed = Apply(project, { buildings: { enabled: true } });

    expect(changed.buildings).toEqual({ enabled: true, mode: 'landmarks' });
    expect(changed.area).toBe(project.area);
    expect(changed.updatedAt).toBe(now);
  });

  it('merges the mode alone', () => {
    const changed = Apply(Project(), { buildings: { mode: 'cityBlocks' } });

    expect(changed.buildings).toEqual({ enabled: false, mode: 'cityBlocks' });
  });
});

describe('print', () => {
  it('starts new projects with the 0.4 mm nozzle', () => {
    expect(Project().print).toEqual({ nozzleMm: 0.4 });
  });

  it('merges the nozzle and does not refit the area', () => {
    const project = Project();
    const changed = Apply(project, { print: { nozzleMm: 0.2 } });

    expect(changed.print).toEqual({ nozzleMm: 0.2 });
    expect(changed.area).toBe(project.area);
  });
});

describe('roads', () => {
  it('starts new projects with roads off, in the building filament', () => {
    const project = Project();

    expect(project.roads).toEqual({ enabled: false });
    expect(project.colors.filaments.roads).toBe(
      project.colors.filaments.buildings,
    );
  });

  it('merges the toggle and does not refit the area', () => {
    const project = Project();
    const changed = Apply(project, { roads: { enabled: true } });

    expect(changed.roads).toEqual({ enabled: true });
    expect(changed.area).toBe(project.area);
  });

  it('counts the road filament only while roads are on', () => {
    const project = Apply(Project(), {
      colors: { filaments: { roads: 'bambu-pla-basic-black' } },
    });
    const withRoads = Apply(project, { roads: { enabled: true } });

    expect(CountPrintColors(project)).toBe(3);
    expect(CountPrintColors(withRoads)).toBe(4);
  });
});

describe('colors', () => {
  it('starts new projects with PLA defaults, 3 print filaments and a limit of 4', () => {
    const project = Project();

    expect(project.colors.material).toBe('pla');
    expect(project.colors.filaments).toEqual(DefaultSlotFilaments('pla'));
    expect(project.colors.maxColors).toBe(4);
    expect(CountPrintColors(project)).toBe(3);
    expect(CountPrintColors({ ...project, buildings: { enabled: true } })).toBe(
      4,
    );
  });

  it('changes one slot and the limit, and does not refit the area', () => {
    const project = Project();
    const changed = Apply(project, {
      colors: {
        filaments: { forest: 'bambu-pla-basic-mistletoe-green' },
        maxColors: 7,
      },
    });

    expect(changed.colors.filaments.forest).toBe(
      'bambu-pla-basic-mistletoe-green',
    );
    expect(changed.colors.filaments.green).toBe(project.colors.filaments.green);
    expect(changed.colors.maxColors).toBe(7);
    expect(changed.area).toBe(project.area);
  });

  it.each([
    ['an unknown filament', 'bambu-pla-basic-unknown'],
    ['a filament of another material', 'bambu-petg-hf-blue'],
  ])('rejects %s', (_label, id) => {
    expect(() =>
      Apply(Project(), { colors: { filaments: { water: id } } }),
    ).toThrow(FilamentChangeError);
  });

  it('rejects an unavailable filament unless the slot already uses it', () => {
    const retired = new Map(catalog);
    const red = catalog.get('bambu-pla-basic-red') as Filament;

    retired.set(red.id, { ...red, available: false });

    expect(() =>
      Apply(Project(), { colors: { filaments: { water: red.id } } }, retired),
    ).toThrow(FilamentChangeError);
    expect(
      Apply(Project(), { colors: { filaments: { route: red.id } } }, retired)
        .colors.filaments.route,
    ).toBe(red.id);
  });

  it('moves every slot to a matching filament when the material changes', () => {
    const project = {
      ...Project(),
      buildings: { enabled: true, mode: 'landmarks' as const },
    };
    const changed = Apply(project, { colors: { material: 'petg' } });
    const { filaments } = changed.colors;

    expect(changed.colors.material).toBe('petg');
    expect(
      colorSlots.every(
        (slot) => catalog.get(filaments[slot])?.material === 'petg',
      ),
    ).toBe(true);

    // Same color names are kept; the count cannot grow
    expect(filaments.water).toBe('bambu-petg-hf-blue');
    expect(filaments.route).toBe('bambu-petg-hf-red');
    expect(filaments.base).toBe('bambu-petg-hf-black');
    expect(CountPrintColors(changed)).toBeLessThanOrEqual(
      CountPrintColors(project),
    );
  });

  it('keeps a slot that was sent with the material change', () => {
    const changed = Apply(Project(), {
      colors: {
        material: 'petg',
        filaments: { route: 'bambu-petg-hf-orange' },
      },
    });

    expect(changed.colors.filaments.route).toBe('bambu-petg-hf-orange');
  });

  it('flags a change that goes over the limit', () => {
    const project = Project();
    const fourth = Apply(project, {
      colors: { filaments: { forest: 'bambu-pla-basic-mistletoe-green' } },
    });
    const fifth = Apply(fourth, {
      colors: { filaments: { urban: 'bambu-pla-basic-gray' } },
    });
    const fifthOnSeven = {
      ...fifth,
      colors: { ...fifth.colors, maxColors: 7 as const },
    };
    const lowered = Apply(fifthOnSeven, { colors: { maxColors: 4 } });

    expect(WorsensColorLimit(project, fourth)).toBe(false);
    expect(WorsensColorLimit(fourth, fifth)).toBe(true);
    expect(WorsensColorLimit(fourth, fifthOnSeven)).toBe(false);
    expect(WorsensColorLimit(fifthOnSeven, lowered)).toBe(true);
  });

  it('lets a project that is already over the limit save other settings', () => {
    const over = Apply(
      {
        ...Project(),
        buildings: { enabled: true, mode: 'landmarks' as const },
      },
      { colors: { filaments: { forest: 'bambu-pla-basic-mistletoe-green' } } },
    );
    const changed = Apply(over, { frame: { sizeMm: 150 } });
    const reduced = Apply(over, {
      colors: { filaments: { buildings: over.colors.filaments.terrain } },
    });

    expect(CountPrintColors(over)).toBe(5);
    expect(WorsensColorLimit(over, changed)).toBe(false);
    expect(WorsensColorLimit(over, reduced)).toBe(false);
  });
});

describe('plate', () => {
  it('starts new projects with no nameplate text, a black plate and white letters', () => {
    const project = Project();

    expect(project.plate).toEqual({ lines: [] });
    expect(project.colors.filaments.plate).toBe('bambu-pla-basic-black');
    expect(project.colors.filaments.plateText).toBe(
      'bambu-pla-basic-jade-white',
    );
    expect(DefaultSlotFilaments('petg').plateText).toBe('bambu-petg-hf-white');
  });

  it.each([
    { plate: { lines: [] } },
    { plate: { lines: ['Amazing thailand marathon 2026'] } },
    { plate: { lines: ['', '21Km Finisher'] } },
  ])('accepts %j', (changes) => {
    expect(ValidateProjectChanges(changes)).toBe(true);
  });

  it.each([
    { plate: {} },
    { plate: { lines: 'Amazing' } },
    { plate: { lines: ['a', 'b', 'c'] } },
    { plate: { lines: [1] } },
    { plate: { lines: ['x'.repeat(201)] } },
    { plate: { lines: ['a'], color: 'red' } },
  ])('rejects %j', (changes) => {
    expect(ValidateProjectChanges(changes)).toBe(false);
  });

  it('stores the lines without empty lines at the end, and does not refit the area', () => {
    const project = Project();
    const changed = Apply(project, { plate: { lines: ['Amazing', ''] } });
    const blank = Apply(project, { plate: { lines: ['', 'Finisher'] } });

    expect(changed.plate).toEqual({ lines: ['Amazing'] });
    expect(blank.plate).toEqual({ lines: ['', 'Finisher'] });
    expect(changed.area).toBe(project.area);
  });

  it('keeps the text on a shape or size change', () => {
    const project = { ...Project(), plate: { lines: ['Amazing'] } };

    expect(Apply(project, { frame: { sizeMm: 150 } }).plate).toEqual({
      lines: ['Amazing'],
    });
  });

  it('never counts the nameplate filaments as print colors', () => {
    const project = Project();
    const changed = Apply(project, {
      colors: {
        filaments: {
          plate: 'bambu-pla-basic-orange',
          plateText: 'bambu-pla-basic-cyan',
        },
      },
    });

    expect(CountPrintColors(changed)).toBe(CountPrintColors(project));
  });
});

describe('WithProjectDefaults', () => {
  it('reads rows from before the nameplate with no text and black and white slots', () => {
    const { plate: _plate, ...row } = Project();
    const {
      plate: _plateSlot,
      plateText: _plateTextSlot,
      ...filaments
    } = row.colors.filaments;
    const project = WithProjectDefaults(
      { ...row, colors: { ...row.colors, filaments } } as never,
      catalog,
    );

    expect(project.plate).toEqual({ lines: [] });
    expect(project.colors.filaments.plate).toBe('bambu-pla-basic-black');
    expect(project.colors.filaments.plateText).toBe(
      'bambu-pla-basic-jade-white',
    );
  });

  /**
   * A stored row with the given colors and no buildings or roads toggle.
   */
  function OldRow(colors: Record<string, unknown>): ProjectRecord {
    const {
      buildings: _buildings,
      roads: _roads,
      print: _print,
      ...row
    } = Project();

    return { ...row, colors } as never;
  }

  it('reads rows with hex colors as the PLA defaults, buildings on, roads off, 0.4 mm nozzle, limit 4', () => {
    const project = WithProjectDefaults(
      OldRow({
        baseColor: '#3a3a3a',
        routeColor: '#d32f2f',
        terrainColors: { terrain: '#c9b38f' },
      }),
      catalog,
    );

    expect(project.buildings).toEqual({ enabled: true, mode: 'cityBlocks' });
    expect(project.roads).toEqual({ enabled: false });
    expect(project.print).toEqual({ nozzleMm: 0.4 });
    expect(project.colors).toEqual({
      material: 'pla',
      filaments: DefaultSlotFilaments('pla'),
      maxColors: 4,
    });
  });

  it('keeps valid filaments and the limit, and resets unknown or wrong-material ids', () => {
    const project = WithProjectDefaults(
      OldRow({
        material: 'pla',
        maxColors: 7,
        filaments: {
          forest: 'bambu-pla-basic-mistletoe-green',
          water: 'bambu-petg-hf-blue',
          route: 'bambu-pla-basic-unknown',
        },
      }),
      catalog,
    );
    const defaults = DefaultSlotFilaments('pla');

    expect(project.colors.maxColors).toBe(7);
    expect(project.colors.filaments.forest).toBe(
      'bambu-pla-basic-mistletoe-green',
    );
    expect(project.colors.filaments.water).toBe(defaults.water);
    expect(project.colors.filaments.route).toBe(defaults.route);
  });

  it('keeps a stored nozzle and resets an unknown one', () => {
    const fine = { ...Project(), print: { nozzleMm: 0.2 } };
    const unknown = { ...Project(), print: { nozzleMm: 0.6 } };

    expect(WithProjectDefaults(fine as never, catalog).print).toEqual({
      nozzleMm: 0.2,
    });
    expect(WithProjectDefaults(unknown as never, catalog).print).toEqual({
      nozzleMm: 0.4,
    });
  });

  it('drops the stored route height of old rows', () => {
    const row = { ...Project(), route: { widthMm: 1.2, heightMm: 0.8 } };

    expect(WithProjectDefaults(row as never, catalog).route).toEqual({
      widthMm: 1.2,
    });
  });
});

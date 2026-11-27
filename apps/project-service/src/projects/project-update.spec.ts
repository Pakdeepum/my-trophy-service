import type { Bbox, ProjectRecord } from '@app/contracts';
import {
  BuildDefaultProject,
  WithProjectDefaults,
} from './project-defaults.js';
import {
  ApplyProjectChanges,
  ValidateProjectChanges,
  WorsensColorLimit,
} from './project-update.js';

const bbox: Bbox = [98.9805, 18.7835, 98.9945, 18.7955];
const now = '2026-11-27T10:00:00.000Z';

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
    { colors: { buildingColor: '#A1B2C3' } },
    { colors: { baseColor: '#000000', routeColor: '#ff0000' } },
    { colors: { terrainColors: { forest: '#2e7d32', water: '#1565c0' } } },
    { colors: { maxColors: 7 } },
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
    { colors: { baseColor: '#000' } },
    { route: {} },
    { route: { widthMm: 0.3 } },
    { route: { widthMm: 2.1 } },
    { route: { widthMm: 0.85 } },
    { route: { widthMm: '1' } },
    { route: { heightMm: 1 } },
    { buildings: {} },
    { buildings: { enabled: 'yes' } },
    { buildings: { enabled: true, color: '#fff' } },
    { colors: { buildingColor: '#fff' } },
    { colors: {} },
    { colors: { terrainColors: {} } },
    { colors: { terrainColors: { vegetation: '#00ff00' } } },
    { colors: { terrainColors: { water: 'blue' } } },
    { colors: { maxColors: 5 } },
    { colors: { maxColors: '4' } },
    { colors: { extra: '#ffffff' } },
    null,
  ])('rejects %j', (changes) => {
    expect(ValidateProjectChanges(changes)).toBe(false);
  });
});

describe('ApplyProjectChanges', () => {
  it('refits the area when the shape changes', () => {
    const project = Project();
    const changed = ApplyProjectChanges(
      project,
      bbox,
      { frame: { shape: 'circle' } },
      now,
    );

    expect(changed.frame.shape).toBe('circle');
    expect(changed.area.sizeMeters).toBeGreaterThan(project.area.sizeMeters);
    expect(changed.updatedAt).toBe(now);
  });

  it('refits the area when the padding changes', () => {
    const project = Project();
    const changed = ApplyProjectChanges(
      project,
      bbox,
      { area: { paddingPct: 50 } },
      now,
    );

    expect(changed.area.paddingPct).toBe(50);
    expect(changed.area.sizeMeters).toBeGreaterThan(project.area.sizeMeters);
  });

  it('keeps the area for a size-only change and merges terrain', () => {
    const project = Project();
    const changed = ApplyProjectChanges(
      project,
      bbox,
      {
        frame: { sizeMm: 150 },
        terrain: { exaggerationMode: 'manual', exaggeration: 3 },
      },
      now,
    );

    expect(changed.area).toEqual(project.area);
    expect(changed.frame).toEqual({ shape: 'square', sizeMm: 150 });
    expect(changed.terrain.exaggeration).toBe(3);
    expect(changed.terrain.targetReliefMm).toBe(20);
  });
});

describe('route width', () => {
  it('merges the width, keeps the height and does not refit the area', () => {
    const project = Project();
    const changed = ApplyProjectChanges(
      project,
      bbox,
      { route: { widthMm: 0.30000000000000004 + 0.1 } },
      now,
    );

    expect(changed.route).toEqual({ widthMm: 0.4, heightMm: 0.8 });
    expect(changed.area).toBe(project.area);
  });

  it('starts new projects at 0.8 mm', () => {
    expect(Project().route).toEqual({ widthMm: 0.8, heightMm: 0.8 });
  });
});

describe('buildings', () => {
  it('starts new projects with buildings off and the default color', () => {
    const project = Project();

    expect(project.buildings).toEqual({ enabled: false });
    expect(project.colors.buildingColor).toBe('#e0e0e0');
  });

  it('merges the toggle and does not refit the area', () => {
    const project = Project();
    const changed = ApplyProjectChanges(
      project,
      bbox,
      { buildings: { enabled: true } },
      now,
    );

    expect(changed.buildings).toEqual({ enabled: true });
    expect(changed.area).toBe(project.area);
    expect(changed.updatedAt).toBe(now);
  });
});

describe('colors', () => {
  it('starts new projects with six terrain colors and a limit of 4', () => {
    const { colors } = Project();

    expect(colors.terrainColors).toEqual({
      terrain: '#c9b38f',
      water: '#4a90d9',
      forest: '#c9b38f',
      green: '#c9b38f',
      urban: '#c9b38f',
      snow: '#c9b38f',
    });
    expect(colors.maxColors).toBe(4);
  });

  it('merges color changes in lowercase and does not refit the area', () => {
    const project = Project();
    const changed = ApplyProjectChanges(
      project,
      bbox,
      {
        colors: {
          buildingColor: '#A1B2C3',
          terrainColors: { forest: '#2E7D32' },
          maxColors: 7,
        },
      },
      now,
    );

    expect(changed.colors.buildingColor).toBe('#a1b2c3');
    expect(changed.colors.terrainColors.forest).toBe('#2e7d32');
    expect(changed.colors.terrainColors.green).toBe('#c9b38f');
    expect(changed.colors.routeColor).toBe('#d32f2f');
    expect(changed.colors.maxColors).toBe(7);
    expect(changed.area).toBe(project.area);
  });

  it('flags a change that goes over the limit', () => {
    const project = Project();
    const fourth = ApplyProjectChanges(
      project,
      bbox,
      { colors: { terrainColors: { forest: '#2e7d32' } } },
      now,
    );
    const fifth = ApplyProjectChanges(
      fourth,
      bbox,
      { colors: { terrainColors: { urban: '#9e9e9e' } } },
      now,
    );
    const lowered = ApplyProjectChanges(
      { ...fifth, colors: { ...fifth.colors, maxColors: 7 } },
      bbox,
      { colors: { maxColors: 4 } },
      now,
    );

    expect(WorsensColorLimit(project, fourth)).toBe(false);
    expect(WorsensColorLimit(fourth, fifth)).toBe(true);
    expect(
      WorsensColorLimit(fourth, { ...fifth, colors: { ...fifth.colors, maxColors: 7 } }),
    ).toBe(false);
    expect(
      WorsensColorLimit({ ...fifth, colors: { ...fifth.colors, maxColors: 7 } }, lowered),
    ).toBe(true);
  });

  it('lets a project that is already over the limit save other settings', () => {
    const over = { ...Project(), buildings: { enabled: true } };

    over.colors = {
      ...over.colors,
      terrainColors: { ...over.colors.terrainColors, forest: '#2e7d32' },
    };

    const changed = ApplyProjectChanges(
      over,
      bbox,
      { frame: { sizeMm: 150 } },
      now,
    );
    const reduced = ApplyProjectChanges(
      over,
      bbox,
      { colors: { buildingColor: '#c9b38f' } },
      now,
    );

    expect(WorsensColorLimit(over, changed)).toBe(false);
    expect(WorsensColorLimit(over, reduced)).toBe(false);
  });
});

describe('WithProjectDefaults', () => {
  /**
   * A stored row from before P5 (no buildings toggle, old color keys).
   */
  function OldRow(colors: Record<string, unknown>): ProjectRecord {
    const { buildings: _buildings, ...row } = Project();

    return { ...row, colors } as never;
  }

  it('reads old rows with buildings on, the default limit and a water color', () => {
    const project = WithProjectDefaults(
      OldRow({
        baseColor: '#3a3a3a',
        routeColor: '#d32f2f',
        terrainColors: { terrain: '#c9b38f' },
      }),
    );

    expect(project.buildings).toEqual({ enabled: true });
    expect(project.colors.buildingColor).toBe('#e0e0e0');
    expect(project.colors.maxColors).toBe(4);
    expect(project.colors.terrainColors).toEqual({
      terrain: '#c9b38f',
      water: '#4a90d9',
      forest: '#c9b38f',
      green: '#c9b38f',
      urban: '#c9b38f',
      snow: '#c9b38f',
    });
  });

  it('moves the vegetation color to forest and green and drops the key', () => {
    const project = WithProjectDefaults(
      OldRow({
        baseColor: '#3a3a3a',
        routeColor: '#d32f2f',
        buildingColor: '#d32f2f',
        terrainColors: {
          terrain: '#C9B38F',
          vegetation: '#2e7d32',
          water: '#1565c0',
        },
      }),
    );

    expect(project.colors.terrainColors).toEqual({
      terrain: '#c9b38f',
      water: '#1565c0',
      forest: '#2e7d32',
      green: '#2e7d32',
      urban: '#c9b38f',
      snow: '#c9b38f',
    });
  });

  it('gives water the terrain color when the default would exceed the limit', () => {
    const project = WithProjectDefaults(
      OldRow({
        baseColor: '#3a3a3a',
        routeColor: '#d32f2f',
        buildingColor: '#e0e0e0',
        terrainColors: { terrain: '#c9b38f', vegetation: '#2e7d32' },
      }),
    );

    expect(project.colors.terrainColors.water).toBe('#c9b38f');
  });
});

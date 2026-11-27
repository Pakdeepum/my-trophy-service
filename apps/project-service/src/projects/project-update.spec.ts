import type { Bbox, ProjectRecord } from '@app/contracts';
import { BuildDefaultProject } from './project-defaults.js';
import {
  ApplyProjectChanges,
  ValidateProjectChanges,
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
  it('starts new projects with buildings on and the default color', () => {
    const project = Project();

    expect(project.buildings).toEqual({ enabled: true });
    expect(project.colors.buildingColor).toBe('#e0e0e0');
  });

  it('merges the toggle and does not refit the area', () => {
    const project = Project();
    const changed = ApplyProjectChanges(
      project,
      bbox,
      { buildings: { enabled: false } },
      now,
    );

    expect(changed.buildings).toEqual({ enabled: false });
    expect(changed.area).toBe(project.area);
    expect(changed.updatedAt).toBe(now);
  });
});

import type {
  ProjectArea,
  ProjectColors,
  ProjectFrame,
  ProjectRouteSettings,
  ProjectTerrainSettings,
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
const route: ProjectRouteSettings = { widthMm: 1.2, heightMm: 0.8 };
const colors: ProjectColors = {
  baseColor: '#3a3a3a',
  routeColor: '#d32f2f',
  buildingColor: '#e0e0e0',
  terrainColors: {
    terrain: '#c9b38f',
    water: '#4a90d9',
    forest: '#c9b38f',
    green: '#c9b38f',
    urban: '#c9b38f',
    snow: '#c9b38f',
  },
  maxColors: 4,
};
const project = {
  area,
  frame,
  terrain,
  route,
  buildings: { enabled: true },
  colors,
};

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

  it('changes with route settings and route or terrain colors', () => {
    const first = ComputeModelConfigHash(project);

    expect(
      ComputeModelConfigHash({ ...project, route: { ...route, heightMm: 1 } }),
    ).not.toBe(first);
    expect(
      ComputeModelConfigHash({ ...project, route: { ...route, widthMm: 0.4 } }),
    ).not.toBe(first);
    expect(
      ComputeModelConfigHash({
        ...project,
        colors: { ...colors, routeColor: '#0000ff' },
      }),
    ).not.toBe(first);
    expect(
      ComputeModelConfigHash({
        ...project,
        colors: {
          ...colors,
          terrainColors: { ...colors.terrainColors, forest: '#2e7d32' },
        },
      }),
    ).not.toBe(first);
  });

  it('ignores the color limit', () => {
    expect(
      ComputeModelConfigHash({ ...project, colors: { ...colors, maxColors: 7 } }),
    ).toBe(ComputeModelConfigHash(project));
  });

  it('ignores the base color and the letter case of colors', () => {
    const first = ComputeModelConfigHash(project);

    expect(
      ComputeModelConfigHash({
        ...project,
        colors: { ...colors, baseColor: '#ffffff' },
      }),
    ).toBe(first);
    expect(
      ComputeModelConfigHash({
        ...project,
        colors: { ...colors, routeColor: '#D32F2F' },
      }),
    ).toBe(first);
  });

  it('changes with the buildings toggle, and with the building color only while on', () => {
    const first = ComputeModelConfigHash(project);
    const off = { ...project, buildings: { enabled: false } };
    const recolored = { ...colors, buildingColor: '#808080' };

    expect(ComputeModelConfigHash(off)).not.toBe(first);
    expect(
      ComputeModelConfigHash({ ...project, colors: recolored }),
    ).not.toBe(first);
    expect(ComputeModelConfigHash({ ...off, colors: recolored })).toBe(
      ComputeModelConfigHash(off),
    );
    expect(
      ComputeModelConfigHash({
        ...project,
        colors: { ...colors, buildingColor: '#E0E0E0' },
      }),
    ).toBe(first);
  });
});

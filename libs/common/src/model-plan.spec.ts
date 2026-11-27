import type {
  ProjectArea,
  ProjectFrame,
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
});

describe('ComputeModelConfigHash', () => {
  it('is stable and changes with the frame', () => {
    const first = ComputeModelConfigHash({ area, frame, terrain });
    const second = ComputeModelConfigHash({
      area: { ...area },
      frame,
      terrain,
    });
    const other = ComputeModelConfigHash({
      area,
      frame: { shape: 'square', sizeMm: 150 },
      terrain,
    });

    expect(first).toHaveLength(16);
    expect(second).toBe(first);
    expect(other).not.toBe(first);
  });
});

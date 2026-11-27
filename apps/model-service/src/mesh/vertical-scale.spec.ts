import type { ProjectTerrainSettings } from '@app/contracts';
import { ComputeVerticalScale, TopZ } from './vertical-scale.js';

const autoTerrain: ProjectTerrainSettings = {
  exaggerationMode: 'auto',
  exaggeration: 1,
  targetReliefMm: 20,
  minThicknessMm: 5.5,
  cellMm: 0.4,
};

describe('ComputeVerticalScale', () => {
  it('fits the relief to the target in auto mode', () => {
    // 100 m relief over 1000 m at 100 mm = 10 mm natural relief -> x2
    const scale = ComputeVerticalScale({
      minHeight: 200,
      maxHeight: 300,
      sizeMm: 100,
      sizeMeters: 1000,
      terrain: autoTerrain,
    });

    expect(scale.exaggeration).toBeCloseTo(2);
    expect(scale.reliefMm).toBeCloseTo(20);
    // A stored 5.5 mm minimum (projects from before P6) is lifted to 7.2
    expect(scale.baseMm).toBeCloseTo(7.2);
    expect(scale.heightMm).toBeCloseTo(27.2);
    expect(TopZ(scale, 200)).toBeCloseTo(7.2);
    expect(TopZ(scale, 300)).toBeCloseTo(27.2);
  });

  it('caps auto exaggeration at 10x for flat areas', () => {
    const scale = ComputeVerticalScale({
      minHeight: 300,
      maxHeight: 310,
      sizeMm: 100,
      sizeMeters: 1600,
      terrain: autoTerrain,
    });

    expect(scale.exaggeration).toBe(10);
  });

  it('uses 1x for a completely flat area', () => {
    const scale = ComputeVerticalScale({
      minHeight: 0,
      maxHeight: 0,
      sizeMm: 100,
      sizeMeters: 1000,
      terrain: autoTerrain,
    });

    expect(scale.exaggeration).toBe(1);
    expect(scale.heightMm).toBeCloseTo(7.2);
  });

  it('uses the manual value and rejects invalid ones', () => {
    const manual = { ...autoTerrain, exaggerationMode: 'manual' as const };

    expect(
      ComputeVerticalScale({
        minHeight: 200,
        maxHeight: 300,
        sizeMm: 100,
        sizeMeters: 1000,
        terrain: { ...manual, exaggeration: 3 },
      }).reliefMm,
    ).toBeCloseTo(30);
    expect(() =>
      ComputeVerticalScale({
        minHeight: 0,
        maxHeight: 1,
        sizeMm: 100,
        sizeMeters: 1000,
        terrain: { ...manual, exaggeration: 0 },
      }),
    ).toThrow();
  });
});

import type { ProjectTerrainSettings } from '@app/contracts';
import {
  ComputeVerticalScale,
  NoiseExaggerationCap,
  TopZ,
} from './vertical-scale.js';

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

  it('caps auto exaggeration at 10x for wide flat areas', () => {
    // 30 m over 20 km at 100 mm: the noise cap (53x) does not bind
    const scale = ComputeVerticalScale({
      minHeight: 300,
      maxHeight: 330,
      sizeMm: 100,
      sizeMeters: 20000,
      terrain: autoTerrain,
    });

    expect(scale.exaggeration).toBe(10);
  });

  it('caps auto exaggeration so data noise stays small in small flat areas', () => {
    // 1600 m at 100 mm: 3 m of noise at 0.0625 mm/m may reach 0.8 mm -> x4.27
    const scale = ComputeVerticalScale({
      minHeight: 300,
      maxHeight: 310,
      sizeMm: 100,
      sizeMeters: 1600,
      terrain: autoTerrain,
    });

    expect(scale.exaggeration).toBeCloseTo(0.8 / (3 * 0.0625));
    expect(scale.reliefMm).toBeCloseTo(10 * 0.0625 * scale.exaggeration);
  });

  it('never lets the noise cap go below 1x', () => {
    // 200 m at 200 mm: 1 mm/m, so 3 m of noise is 3 mm even at 1x
    expect(NoiseExaggerationCap(1)).toBe(1);
    expect(
      ComputeVerticalScale({
        minHeight: 10,
        maxHeight: 15,
        sizeMm: 200,
        sizeMeters: 200,
        terrain: autoTerrain,
      }).exaggeration,
    ).toBe(1);
  });

  it('does not apply the noise cap in manual mode', () => {
    const scale = ComputeVerticalScale({
      minHeight: 300,
      maxHeight: 310,
      sizeMm: 100,
      sizeMeters: 1600,
      terrain: { ...autoTerrain, exaggerationMode: 'manual', exaggeration: 10 },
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

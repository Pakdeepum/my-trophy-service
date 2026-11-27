import { CreateRpcError } from '@app/common';
import {
  apiErrorCodes,
  generationLimits,
  terrainSmoothing,
  type ProjectTerrainSettings,
} from '@app/contracts';

/**
 * How terrain heights (meters) become model heights (mm).
 */
export interface VerticalScale {
  scaleMmPerMeter: number;
  exaggeration: number;
  zScale: number;
  baseMm: number;
  minHeight: number;
  maxHeight: number;
  reliefMm: number;
  heightMm: number;
}

/**
 * Highest auto exaggeration that keeps `noiseMeters` of data noise at or
 * below `maxNoiseMm` on the print. Never below 1x. Binds only for small,
 * flat areas (for example 4.3x for 1.6 km at 100 mm); wide areas get far
 * more than `maxAutoExaggeration`.
 */
export function NoiseExaggerationCap(scaleMmPerMeter: number): number {
  const { noiseMeters, maxNoiseMm } = terrainSmoothing;

  return Math.max(1, maxNoiseMm / (noiseMeters * scaleMmPerMeter));
}

/**
 * Compute the vertical scale.
 * - Horizontal scale: sizeMm / sizeMeters.
 * - Auto: exaggeration fits the relief to `targetReliefMm`, capped at
 *   `maxAutoExaggeration` and at `NoiseExaggerationCap` (flat areas would
 *   otherwise amplify data noise).
 * - Manual: the project's exaggeration.
 * - The lowest point sits `baseMm` above the bottom (at least the minimum thickness).
 */
export function ComputeVerticalScale(input: {
  minHeight: number;
  maxHeight: number;
  sizeMm: number;
  sizeMeters: number;
  terrain: ProjectTerrainSettings;
}): VerticalScale {
  const { minHeight, maxHeight, sizeMm, sizeMeters, terrain } = input;
  const scaleMmPerMeter = sizeMm / sizeMeters;
  const naturalReliefMm = (maxHeight - minHeight) * scaleMmPerMeter;
  let exaggeration: number;

  if (terrain.exaggerationMode === 'manual') {
    if (!Number.isFinite(terrain.exaggeration) || terrain.exaggeration <= 0) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'Manual exaggeration must be a positive number',
      );
    }

    exaggeration = terrain.exaggeration;
  } else if (naturalReliefMm > 1e-3) {
    exaggeration = Math.min(
      terrain.targetReliefMm / naturalReliefMm,
      generationLimits.maxAutoExaggeration,
      NoiseExaggerationCap(scaleMmPerMeter),
    );
  } else {
    exaggeration = 1;
  }

  const zScale = scaleMmPerMeter * exaggeration;
  const baseMm = Math.max(
    terrain.minThicknessMm,
    generationLimits.minThicknessMm,
  );
  const reliefMm = naturalReliefMm * exaggeration;

  return {
    scaleMmPerMeter,
    exaggeration,
    zScale,
    baseMm,
    minHeight,
    maxHeight,
    reliefMm,
    heightMm: baseMm + reliefMm,
  };
}

/**
 * Model top height (mm) for a terrain height (m).
 */
export function TopZ(scale: VerticalScale, heightMeters: number): number {
  return scale.baseMm + (heightMeters - scale.minHeight) * scale.zScale;
}

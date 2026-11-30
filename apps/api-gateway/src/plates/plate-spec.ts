import { FindPlateTextProblem, NormalizePlateLines } from '@app/common';
import {
  frameSizesMm,
  type FrameShape,
  type FrameSizeMm,
  type PlateSpec,
  type ProjectView,
} from '@app/contracts';

/**
 * The nameplate model-service should build for a project on this frame, or
 * null when there is none: no text, or text that does not fit the shape and
 * size (the plate buttons are hidden then). The colors come from the
 * project's current `plate` and `plateText` filaments.
 */
export function PlateSpecOf(
  project: ProjectView,
  shape: FrameShape,
  sizeMm: number,
): PlateSpec | null {
  const lines = NormalizePlateLines(project.plate?.lines ?? []);
  const sizes: readonly number[] = frameSizesMm;

  if (
    !sizes.includes(sizeMm) ||
    lines.every((line) => line.trim() === '') ||
    FindPlateTextProblem(shape, sizeMm as FrameSizeMm, lines) !== null
  ) {
    return null;
  }

  return {
    shape,
    sizeMm,
    lines,
    plate: project.palette.plate,
    plateText: project.palette.plateText,
  };
}

import { CapsulePoints, WasmScope, type PlanePoint } from '@app/common';
import { plateFont } from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';

// Tolerance of the final simplify (mm)
const textSimplifyMm = 0.005;

// Closing radius of the nameplate text: fills only background narrower
// than the smallest designed gap, so every gap of the font stays open
export const plateTextCloseMm = plateFont.minGapMm / 2 - 0.01;

/**
 * 2D ink (mm) of stroke centerlines drawn with round-ended strokes of
 * `strokeMm`. Returns a live CrossSection the caller must delete.
 * 1. One capsule per segment (a one-point stroke is a dot), all joined in
 *    one pass (Positive fill rule).
 * 2. Closing by `closeMm` when it is over 0: fills the thin wedges of
 *    background where two strokes meet at a sharp angle (M, V, K), which no
 *    nozzle could print as a gap.
 * 3. Simplify.
 */
export function BuildStrokeInk(
  wasm: ManifoldToplevel,
  strokes: PlanePoint[][],
  strokeMm: number,
  closeMm: number,
): CrossSection {
  const scope = new WasmScope();

  try {
    const radius = strokeMm / 2;
    const capsules: PlanePoint[][] = [];

    for (const stroke of strokes) {
      if (stroke.length === 1) {
        capsules.push(
          CapsulePoints(
            stroke[0],
            stroke[0],
            radius,
            plateFont.capsuleSegments,
          ),
        );
      }

      for (let index = 1; index < stroke.length; index++) {
        capsules.push(
          CapsulePoints(
            stroke[index - 1],
            stroke[index],
            radius,
            plateFont.capsuleSegments,
          ),
        );
      }
    }

    let ink = scope.Track(wasm.CrossSection.ofPolygons(capsules, 'Positive'));

    if (closeMm > 0) {
      const grown = scope.Track(ink.offset(closeMm, 'Round'));

      ink = scope.Track(grown.offset(-closeMm, 'Round'));
    }

    return ink.simplify(textSimplifyMm);
  } finally {
    scope.Dispose();
  }
}

/**
 * 2D ink (mm) of nameplate text in the plate font: 0.8 mm strokes, wedges
 * under the smallest gap filled. Returns a live CrossSection the caller
 * must delete.
 */
export function BuildPlateTextSection(
  wasm: ManifoldToplevel,
  strokes: PlanePoint[][],
): CrossSection {
  return BuildStrokeInk(wasm, strokes, plateFont.strokeMm, plateTextCloseMm);
}

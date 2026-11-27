import type { PlanePoint } from '@app/common';
import { generationLimits } from '@app/contracts';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import { WasmScope } from '../manifold/wasm-scope.js';
import { CapsulePoints } from '../roads/road-footprint.js';
import { LayoutStrokeText } from './stroke-glyphs.js';

const capsuleSegments = 16;
const textSimplifyMm = 0.01;

/**
 * 2D outline (mm) of a text line drawn with single-stroke glyphs, its ink
 * box centered on `center`. Returns a live CrossSection the caller must
 * delete.
 * 1. One capsule per stroke segment, `strokeMm` wide, all joined in one
 *    pass (Positive fill rule).
 * 2. Closing (grow then shrink by half the minimum feature): fills the thin
 *    wedges of material left where strokes meet at a sharp angle (M, y).
 * 3. Simplify.
 */
export function BuildTextSection(
  wasm: ManifoldToplevel,
  text: string,
  capHeightMm: number,
  strokeMm: number,
  center: PlanePoint,
): CrossSection {
  const scope = new WasmScope();

  try {
    const layout = LayoutStrokeText(text);
    const ys = layout.strokes.flat().map((point) => point[1]);
    const shiftX = center[0] - (layout.width / 2) * capHeightMm;
    const shiftY =
      center[1] - ((Math.min(...ys) + Math.max(...ys)) / 2) * capHeightMm;
    const capsules: PlanePoint[][] = [];

    for (const stroke of layout.strokes) {
      const points = stroke.map(
        ([x, y]): PlanePoint => [
          shiftX + x * capHeightMm,
          shiftY + y * capHeightMm,
        ],
      );

      for (let index = 1; index < points.length; index++) {
        capsules.push(
          CapsulePoints(
            points[index - 1],
            points[index],
            strokeMm / 2,
            capsuleSegments,
          ),
        );
      }
    }

    const halfFeature = generationLimits.minFeatureMm / 2;
    const ink = scope.Track(wasm.CrossSection.ofPolygons(capsules, 'Positive'));
    const grown = scope.Track(ink.offset(halfFeature, 'Round'));
    const closed = scope.Track(grown.offset(-halfFeature, 'Round'));

    return closed.simplify(textSimplifyMm);
  } finally {
    scope.Dispose();
  }
}

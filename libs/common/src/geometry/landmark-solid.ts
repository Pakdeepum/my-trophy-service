import { landmarkModelLimits, type FrameSizeMm } from '@app/contracts';
import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import { DecomposeSection } from './decompose.js';
import { ParseStl, StlToManifold } from './stl-reader.js';
import { WasmScope } from './wasm-scope.js';

// Thin pieces smaller than this (mm²) are offset round-off along the
// edges of thick parts, not real thin parts
const minThinPieceMm2 = 1e-3;
const roundSegments = 16;

/**
 * A landmark model ready to place, in mm at print scale: centered on the
 * center of its XY box, bottom at z = 0, turned by its rotation, simplified
 * and with thin parts grown (`ThickenThinParts`).
 * - `solid`: the model
 * - `base`: its bottom slice, the outline the plinth below it takes (the
 *   footprint when the bottom slice is empty)
 * - `footprint`: its outline seen from above
 * - `scale`: mm per model unit; `heightMm`: its printed height
 * The caller deletes `solid`, `base` and `footprint`.
 */
export interface LandmarkSolid {
  solid: Manifold;
  base: CrossSection;
  footprint: CrossSection;
  scale: number;
  heightMm: number;
}

/**
 * Scale of a model (mm per model unit) from the size of its bounding box:
 * the longest side of its XY box becomes `baseMm` of the frame size, unless
 * that makes it taller than `maxHeightMm` (then the height decides).
 */
export function LandmarkModelScale(
  sizeUnits: readonly [number, number, number],
  sizeMm: FrameSizeMm,
): number {
  const [x, y, z] = sizeUnits;

  return Math.min(
    landmarkModelLimits.baseMm[sizeMm] / Math.max(x, y),
    landmarkModelLimits.maxHeightMm / z,
  );
}

/**
 * The thin parts of a section: what an opening by half of `thickenMm`
 * (Miter, so square corners survive) removes, without the hairline slivers
 * offset round-off leaves along thick edges (pieces under
 * `minThinPieceMm2`). Null when there are none.
 */
function ThinParts(
  wasm: ManifoldToplevel,
  scope: WasmScope,
  section: CrossSection,
): { thin: CrossSection; thick: CrossSection } | null {
  const radius = landmarkModelLimits.thickenMm / 2;
  const shrunk = scope.Track(section.offset(-radius, 'Miter', 2));
  const thick = scope.Track(shrunk.offset(radius, 'Miter', 2));
  const thin = scope.Track(section.subtract(thick));

  if (thin.isEmpty() || thin.area() < minThinPieceMm2) {
    return null;
  }

  const pieces = DecomposeSection(wasm, thin).map((piece) =>
    scope.Track(piece),
  );
  const kept = pieces.filter((piece) => piece.area() >= minThinPieceMm2);

  if (kept.length === 0) {
    return null;
  }

  return { thin: scope.Track(wasm.CrossSection.union(kept)), thick };
}

/**
 * Grow the thin parts of one slice to at least `thickenMm`: two passes, each
 * growing the parts still thinner than that by a quarter of `thickenMm` per
 * side. A part w wide ends 0.8 to 1.2 mm wide instead of w + 0.8 mm. Returns
 * the region to add (the grown thin parts, without the slice's thick part),
 * or null when nothing is thin.
 */
function ThickenSlice(
  wasm: ManifoldToplevel,
  scope: WasmScope,
  section: CrossSection,
): CrossSection | null {
  const grow = landmarkModelLimits.thickenMm / 4;
  const first = ThinParts(wasm, scope, section);

  if (!first) {
    return null;
  }

  let current = scope.Track(
    section.add(first.thin.offset(grow, 'Round', 2, roundSegments)),
  );
  const second = ThinParts(wasm, scope, current);

  if (second) {
    current = scope.Track(
      current.add(second.thin.offset(grow, 'Round', 2, roundSegments)),
    );
  }

  const extra = scope.Track(current.subtract(first.thick));

  return extra.isEmpty() ? null : extra;
}

/**
 * Grow the parts of a model thinner than `thickenMm`, so they print. The
 * model is sliced in the middle of every `layerMm` layer; each slice's
 * grown thin parts become a prism over that layer, unioned with the model.
 * Thick parts keep the model's own surface. Returns a new manifold.
 */
export function ThickenThinParts(
  wasm: ManifoldToplevel,
  solid: Manifold,
  heightMm: number,
): Manifold {
  const scope = new WasmScope();
  const layer = landmarkModelLimits.layerMm;
  const layerCount = Math.ceil(heightMm / layer - 1e-9);

  try {
    const prisms: Manifold[] = [];

    for (let index = 0; index < layerCount; index++) {
      const bottom = index * layer;
      const top = Math.min(heightMm, bottom + layer);
      const section = scope.Track(solid.slice((bottom + top) / 2));

      if (section.isEmpty()) {
        continue;
      }

      const extra = ThickenSlice(wasm, scope, section);

      if (extra) {
        const extruded = scope.Track(extra.extrude(top - bottom));

        prisms.push(scope.Track(extruded.translate(0, 0, bottom)));
      }
    }

    return prisms.length > 0
      ? wasm.Manifold.union([solid, ...prisms])
      : solid.translate(0, 0, 0);
  } finally {
    scope.Dispose();
  }
}

/**
 * Read an uploaded landmark model (STL) and prepare it for a frame size and
 * rotation (see `LandmarkSolid`): scaled by `LandmarkModelScale`, turned
 * clockwise seen from above, simplified at `simplifyMm`, thin parts grown.
 * terrain-service takes the footprint for the layer and model-service the
 * solid, from this same function. Throws `StlParseError` for a file that is
 * not a closed solid.
 */
export function PrepareLandmarkSolid(
  wasm: ManifoldToplevel,
  bytes: Uint8Array,
  options: { sizeMm: FrameSizeMm; rotationDeg: number },
): LandmarkSolid {
  const scope = new WasmScope();

  try {
    const raw = scope.Track(StlToManifold(wasm, ParseStl(bytes)));
    const box = raw.boundingBox();
    const size: [number, number, number] = [
      box.max[0] - box.min[0],
      box.max[1] - box.min[1],
      box.max[2] - box.min[2],
    ];
    const scale = LandmarkModelScale(size, options.sizeMm);
    const centered = scope.Track(
      raw.translate(
        -(box.min[0] + box.max[0]) / 2,
        -(box.min[1] + box.max[1]) / 2,
        -box.min[2],
      ),
    );
    const scaled = scope.Track(centered.scale(scale));

    // manifold turns counter-clockwise for a positive angle about +Z
    const turned = scope.Track(scaled.rotate(0, 0, -options.rotationDeg));
    const simplified = scope.Track(
      turned.simplify(landmarkModelLimits.simplifyMm),
    );
    const heightMm = size[2] * scale;
    const solid = scope.Track(ThickenThinParts(wasm, simplified, heightMm));
    const footprint = scope.Track(solid.project());
    const bottomSlice = scope.Track(
      solid.slice(Math.min(landmarkModelLimits.layerMm, heightMm) / 2),
    );
    const base = bottomSlice.isEmpty()
      ? scope.Track(footprint.translate(0, 0))
      : bottomSlice;

    return {
      solid: scope.Release(solid),
      base: scope.Release(base),
      footprint: scope.Release(footprint),
      scale,
      heightMm,
    };
  } finally {
    scope.Dispose();
  }
}

import {
  landmarkModelLimits,
  nozzleProfiles,
  type FrameSizeMm,
  type NozzleMm,
} from '@app/contracts';
import type {
  Box,
  CrossSection,
  Manifold,
  ManifoldToplevel,
} from 'manifold-3d';
import { DecomposeSection, DecomposeSolid } from './decompose.js';
import { ParseStl, StlToManifold } from './stl-reader.js';
import { WasmScope } from './wasm-scope.js';

// Thin pieces smaller than this (mm²) are offset round-off along the
// edges of thick parts, not real thin parts
const minThinPieceMm2 = 1e-3;
const roundSegments = 16;

// Pieces smaller than this share of the model's volume are specks: they are
// left out without counting as floating
const minPieceVolumeShare = 1e-6;

/**
 * A landmark model in its own units after `CleanLandmarkModel`: one outward
 * solid (`solid`, the caller deletes it), the pieces left out because they
 * float (`floatingCount`), and the size of its bounding box.
 */
export interface CleanLandmark {
  solid: Manifold;
  floatingCount: number;
  sizeUnits: [number, number, number];
}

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
 * Size (x, y, z) of a bounding box.
 */
function BoxSize(box: Box): [number, number, number] {
  return [
    box.max[0] - box.min[0],
    box.max[1] - box.min[1],
    box.max[2] - box.min[2],
  ];
}

/**
 * One solid from the shells of an uploaded model. Model files often hold
 * several shells that overlap (a spire standing into a roof), or a shell
 * whose faces point inward (manifold-3d reads it as a hole, so what stands
 * on it floats). Each shell is turned outward and all are unioned as
 * separate operands, so overlaps are resolved. A hollow inside the model is
 * filled. Returns a new manifold.
 */
export function NormalizeShells(
  wasm: ManifoldToplevel,
  solid: Manifold,
): Manifold {
  const scope = new WasmScope();

  try {
    const shells = DecomposeSolid(wasm, solid).map((shell) =>
      scope.Track(shell),
    );

    if (shells.length === 1 && shells[0].volume() > 0) {
      return shells[0].translate(0, 0, 0);
    }

    const outward = shells.map((shell) => {
      if (shell.volume() >= 0) {
        return shell;
      }

      // Same triangles in the opposite order: the faces point outward
      const mesh = shell.getMesh();
      const triVerts = new Uint32Array(mesh.triVerts.length);

      for (let index = 0; index < triVerts.length; index += 3) {
        triVerts[index] = mesh.triVerts[index];
        triVerts[index + 1] = mesh.triVerts[index + 2];
        triVerts[index + 2] = mesh.triVerts[index + 1];
      }

      return scope.Track(
        new wasm.Manifold(
          new wasm.Mesh({
            numProp: mesh.numProp,
            vertProperties: mesh.vertProperties,
            triVerts,
          }),
        ),
      );
    });

    return wasm.Manifold.union(outward);
  } finally {
    scope.Dispose();
  }
}

/**
 * Clean an uploaded model for a frame size and nozzle (`NormalizeShells`),
 * then leave out the pieces that would float on the print: their lowest
 * point is above the bottom slice (half of `layerMm` above the model's
 * bottom, at the model's scale for `sizeMm` and `nozzleMm`), so nothing
 * under them holds them up. Specks under `minPieceVolumeShare` of the volume
 * are left out too, without counting. The upload check asks where the model
 * prints largest, where this test is strictest.
 */
export function CleanLandmarkModel(
  wasm: ManifoldToplevel,
  raw: Manifold,
  sizeMm: FrameSizeMm,
  nozzleMm: NozzleMm,
): CleanLandmark {
  const scope = new WasmScope();

  try {
    const united = scope.Track(NormalizeShells(wasm, raw));
    const box = united.boundingBox();
    const scale = LandmarkModelScale(BoxSize(box), sizeMm, nozzleMm);
    const bottomSliceTop = box.min[2] + landmarkModelLimits.layerMm / 2 / scale;
    const minVolume = united.volume() * minPieceVolumeShare;
    const pieces = DecomposeSolid(wasm, united)
      .map((piece) => scope.Track(piece))
      .filter((piece) => piece.volume() >= minVolume);
    const grounded = pieces.filter(
      (piece) => piece.boundingBox().min[2] <= bottomSliceTop,
    );
    const solid =
      grounded.length === pieces.length && pieces.length === 1
        ? united.translate(0, 0, 0)
        : wasm.Manifold.compose(grounded);

    return {
      solid,
      floatingCount: pieces.length - grounded.length,
      sizeUnits: BoxSize(solid.boundingBox()),
    };
  } finally {
    scope.Dispose();
  }
}

/**
 * Scale of a model (mm per model unit) from the size of its bounding box:
 * the longest side of its XY box becomes the nozzle's `landmarkModelBaseMm`
 * of the frame size, unless that makes it taller than `maxHeightMm` (then
 * the height decides).
 */
export function LandmarkModelScale(
  sizeUnits: readonly [number, number, number],
  sizeMm: FrameSizeMm,
  nozzleMm: NozzleMm,
): number {
  const [x, y, z] = sizeUnits;

  return Math.min(
    nozzleProfiles[nozzleMm].landmarkModelBaseMm[sizeMm] / Math.max(x, y),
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
  thickenMm: number,
): { thin: CrossSection; thick: CrossSection } | null {
  const radius = thickenMm / 2;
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
 * side. A part ends `thickenMm` to 1.5 x `thickenMm` wide instead of its
 * width + `thickenMm`. Returns the region to add (the grown thin parts,
 * without the slice's thick part), or null when nothing is thin.
 */
function ThickenSlice(
  wasm: ManifoldToplevel,
  scope: WasmScope,
  section: CrossSection,
  thickenMm: number,
): CrossSection | null {
  const grow = thickenMm / 4;
  const first = ThinParts(wasm, scope, section, thickenMm);

  if (!first) {
    return null;
  }

  let current = scope.Track(
    section.add(first.thin.offset(grow, 'Round', 2, roundSegments)),
  );
  const second = ThinParts(wasm, scope, current, thickenMm);

  if (second) {
    current = scope.Track(
      current.add(second.thin.offset(grow, 'Round', 2, roundSegments)),
    );
  }

  const extra = scope.Track(current.subtract(first.thick));

  return extra.isEmpty() ? null : extra;
}

/**
 * Grow the parts of a model thinner than `thickenMm` (the nozzle's), so they
 * print. The model is sliced in the middle of every `layerMm` layer; each
 * slice's grown thin parts become a prism over that layer, unioned with the
 * model. Thick parts keep the model's own surface. Returns a new manifold.
 */
export function ThickenThinParts(
  wasm: ManifoldToplevel,
  solid: Manifold,
  heightMm: number,
  thickenMm: number,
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

      const extra = ThickenSlice(wasm, scope, section, thickenMm);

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
 * Read an uploaded landmark model (STL) and prepare it for a frame size,
 * nozzle and rotation (see `LandmarkSolid`): cleaned by `CleanLandmarkModel`
 * (shells joined, floating pieces left out), scaled by `LandmarkModelScale`,
 * turned clockwise seen from above, simplified at `simplifyMm`, thin parts
 * grown to the nozzle's `thickenMm`.
 * terrain-service takes the footprint for the layer and model-service the
 * solid, from this same function. Throws `StlParseError` for a file that is
 * not a closed solid.
 */
export function PrepareLandmarkSolid(
  wasm: ManifoldToplevel,
  bytes: Uint8Array,
  options: { sizeMm: FrameSizeMm; nozzleMm: NozzleMm; rotationDeg: number },
): LandmarkSolid {
  const scope = new WasmScope();

  try {
    const raw = scope.Track(StlToManifold(wasm, ParseStl(bytes)));
    const model = scope.Track(
      CleanLandmarkModel(wasm, raw, options.sizeMm, options.nozzleMm).solid,
    );
    const box = model.boundingBox();
    const size = BoxSize(box);
    const scale = LandmarkModelScale(size, options.sizeMm, options.nozzleMm);
    const centered = scope.Track(
      model.translate(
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
    const solid = scope.Track(
      ThickenThinParts(
        wasm,
        simplified,
        heightMm,
        nozzleProfiles[options.nozzleMm].thickenMm,
      ),
    );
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

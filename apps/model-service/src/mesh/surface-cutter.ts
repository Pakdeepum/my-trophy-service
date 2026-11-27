import { CreateRpcError } from '@app/common';
import { apiErrorCodes } from '@app/contracts';
import type { CrossSection, Manifold } from 'manifold-3d';
import { WasmScope } from '../manifold/wasm-scope.js';
import type { SurfaceSampler } from './surface-sampler.js';

// Finer than the body's 0.02 mm: at 0.02 a 0.4 mm ribbon came out 0.37 mm wide
const cutterSimplifyMm = 0.005;

/**
 * Vertical range of a surface cutter relative to the terrain surface, mm
 * (negative is below the surface).
 */
export interface SurfaceCutterOptions {
  bottomOffsetMm: number;
  topOffsetMm: number;
  cellMm: number;
}

/**
 * Turn a 2D region into a solid that follows the terrain surface: its bottom
 * is `bottomOffsetMm` and its top `topOffsetMm` from the surface at every point.
 * Returns a live manifold the caller must delete.
 * Steps: extrude, refine to the cell size, then shift each vertical column
 * by the surface height under it (walls stay vertical, so the solid stays valid).
 */
export function BuildSurfaceCutter(
  section: CrossSection,
  sampler: SurfaceSampler,
  options: SurfaceCutterOptions,
): Manifold {
  const { bottomOffsetMm, topOffsetMm, cellMm } = options;

  if (!(topOffsetMm > bottomOffsetMm)) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      'Surface cutter top must be above its bottom',
    );
  }

  const scope = new WasmScope();

  try {
    const prism = scope.Track(section.extrude(topOffsetMm - bottomOffsetMm));
    const refined = scope.Track(prism.refineToLength(cellMm));

    // The callback gets a view on the WASM heap: only plain math here
    const warped = scope.Track(
      refined.warpBatch((verts, count) => {
        for (let index = 0; index < count; index++) {
          verts[index * 3 + 2] +=
            sampler(verts[index * 3], verts[index * 3 + 1]) + bottomOffsetMm;
        }
      }),
    );
    const cutter = scope.Track(warped.simplify(cutterSimplifyMm));
    const status = cutter.status();

    if (status !== 'NoError' || cutter.isEmpty()) {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        `Surface cutter is not a valid manifold (${status})`,
      );
    }

    return scope.Release(cutter);
  } finally {
    scope.Dispose();
  }
}

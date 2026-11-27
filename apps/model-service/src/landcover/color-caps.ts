import { CreateRpcError, type PlanePoint } from '@app/common';
import {
  apiErrorCodes,
  generationLimits,
  landCoverGeometry,
} from '@app/contracts';
import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import { WasmScope } from '../manifold/wasm-scope.js';
import type { SurfaceSampler } from '../mesh/surface-sampler.js';
import { BuildTerrainManifold } from '../mesh/terrain-solid.js';

/**
 * A color cap part (`cutter`) and the pocket the earlier parts give up
 * (`clearance`). The caller must delete both.
 */
export interface ColorCap {
  cutter: Manifold;
  clearance: Manifold;
}

const floorMarginMm = 1;
const topMarginMm = 1;

/**
 * The floor solid of every cap: a second terrain solid on the outline grown
 * by `floorMarginMm`, not simplified, moved down by `capDepthMm`. Pockets and
 * caps take their floors from it, so the two floors are the same triangles,
 * and its walls never line up with the body walls (coplanar walls leave
 * slivers). Returns a live manifold the caller must delete.
 */
export function BuildCapFloor(
  wasm: ManifoldToplevel,
  sampler: SurfaceSampler,
  outlineMm: PlanePoint[],
  cellMm: number,
): Manifold {
  const scope = new WasmScope();

  try {
    const outline = scope.Track(wasm.CrossSection.ofPolygons([outlineMm]));
    const grown = scope.Track(outline.offset(floorMarginMm, 'Miter', 2));
    const ring = grown.toPolygons()[0].map(
      (point): PlanePoint => [point[0], point[1]],
    );
    // Not simplified: simplify can fold a surface, and the floors must not fold
    const solid = scope.Track(
      BuildTerrainManifold(wasm, sampler, ring, cellMm, { simplify: false }),
    );

    return solid.translate(0, 0, -landCoverGeometry.capDepthMm);
  } finally {
    scope.Dispose();
  }
}

/**
 * Options of a color cap.
 * - `levelMm`: how far the cap sits below the terrain surface (0 = flush,
 *   negative = recessed). The cap keeps `capDepthMm` thickness below it.
 * - `clearanceTopZ`: the pocket reaches at least this high, so a cap claimed
 *   after the buildings also takes their volume above the body.
 */
export interface ColorCapOptions {
  levelMm?: number;
  clearanceTopZ?: number;
}

/**
 * Cap of one color region: the top `capDepthMm` of the body inside the
 * region, moved down by `levelMm`. `floor` comes from `BuildCapFloor`.
 * Returns null when nothing of the body is inside.
 * - Level floor: `floor` moved down by `levelMm` (the same triangles, so the
 *   pocket floor and the cap floor stay matching surfaces).
 * - Pocket (clearance): everything above the level floor inside the region
 *   grown by `partGapMm`. A recessed cap leaves air above itself.
 * - Cap: the body moved down by `levelMm`, inside the region, above the
 *   level floor moved up by `capLiftGaps` gaps. Its walls stay one gap inside
 *   the pocket walls and its floor `capLiftGaps` gaps above the pocket floor,
 *   so the cap and the body never touch. Its top is the body top moved down.
 */
export function BuildColorCap(
  wasm: ManifoldToplevel,
  region: CrossSection,
  body: Manifold,
  floor: Manifold,
  options: ColorCapOptions = {},
): ColorCap | null {
  const scope = new WasmScope();
  const gap = generationLimits.partGapMm;
  const levelMm = options.levelMm ?? 0;

  try {
    const topZ =
      Math.max(
        body.boundingBox().max[2],
        floor.boundingBox().max[2],
        options.clearanceTopZ ?? -Infinity,
      ) + topMarginMm;

    /**
     * Prism of a section from z = 0 (inside the floor) to above the body.
     */
    const Prism = (section: CrossSection): Manifold =>
      scope.Track(section.extrude(topZ));
    const levelFloor =
      levelMm === 0 ? floor : scope.Track(floor.translate(0, 0, levelMm));
    const source =
      levelMm === 0 ? body : scope.Track(body.translate(0, 0, levelMm));
    const grown = scope.Track(region.offset(gap, 'Miter', 2));
    const clearance = scope.Track(Prism(grown).subtract(levelFloor));
    const liftedFloor = scope.Track(
      levelFloor.translate(0, 0, landCoverGeometry.capLiftGaps * gap),
    );
    const inRegion = scope.Track(source.intersect(Prism(region)));
    const cap = scope.Track(inRegion.subtract(liftedFloor));

    for (const [name, solid] of [
      ['cap', cap],
      ['pocket', clearance],
    ] as const) {
      const status = solid.status();

      if (status !== 'NoError') {
        throw CreateRpcError(
          apiErrorCodes.modelFailed,
          `Color ${name} is not a valid manifold (${status})`,
        );
      }
    }

    if (cap.isEmpty()) {
      return null;
    }

    return {
      cutter: scope.Release(cap),
      clearance: scope.Release(clearance),
    };
  } finally {
    scope.Dispose();
  }
}

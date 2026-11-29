import {
  CreateRpcError,
  PrepareLandmarkSolid,
  StlParseError,
  WasmScope,
  type LandmarkSolid,
} from '@app/common';
import {
  apiErrorCodes,
  buildingGeometry,
  generationLimits,
  landmarkModelLimits,
  type FrameSizeMm,
  type NozzleMm,
} from '@app/contracts';
import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import type { SurfaceSampler } from '../mesh/surface-sampler.js';
import type { LandmarkModelMm } from './building-layer-reader.js';
import { SampleGroundRange } from './building-solids.js';

// How far the plinth reaches up into the model's first layer (mm)
const plinthOverlapMm = landmarkModelLimits.layerMm / 2;

/**
 * A landmark model of the layer with the bytes of its STL.
 */
export interface LandmarkModelSource {
  model: LandmarkModelMm;
  bytes: Uint8Array;
}

/**
 * The landmark models part shape (`cutter`), what the body and the color
 * caps give up (`clearance`: each plinth grown by `partGapMm`; nothing below
 * the ground is higher than a model's bottom, so the plinths are all that
 * meet them), their footprints as one section (water and roads give it up,
 * and their level strips are cleaned against it like the route), and how
 * many models were built. The caller deletes `cutter`, `clearance` and
 * `footprint`.
 */
export interface LandmarkModelsCutter {
  cutter: Manifold;
  clearance: Manifold;
  footprint: CrossSection;
  count: number;
}

/**
 * Settings of the landmark models cutter: the frame size and the nozzle of
 * the building layer (they set the model size and thin parts) and the
 * ground sample spacing.
 */
export interface LandmarkModelsCutterOptions {
  sizeMm: FrameSizeMm;
  nozzleMm: NozzleMm;
  cellMm: number;
}

/**
 * One solid holding every landmark model, or null when there is none.
 * Each model (`PrepareLandmarkSolid`, the same shape the layer footprint
 * came from) stands on its center from the layer:
 * - its bottom sits on the highest ground under its footprint, so all of it
 *   stays visible
 * - a plinth (its bottom slice) fills down to `embedMm` below the lowest
 *   ground, so nothing hangs in the air on a slope
 * - it is kept inside its layer footprint grown by `columnGrowMm`, so it is
 *   cut where the layer cut it (the route, the frame edge, an older model)
 * The clearance is built from 2D offsets, not from 3D copies of the model:
 * a union of near-coincident copies of a detailed mesh is slow.
 * Throws MODEL_FAILED when an STL cannot be read. Returns live manifolds
 * the caller must delete.
 */
export function BuildLandmarkModelsCutter(
  wasm: ManifoldToplevel,
  sources: readonly LandmarkModelSource[],
  sampler: SurfaceSampler,
  options: LandmarkModelsCutterOptions,
): LandmarkModelsCutter | null {
  if (sources.length === 0) {
    return null;
  }

  const scope = new WasmScope();

  try {
    const solids: Manifold[] = [];
    const clearances: Manifold[] = [];
    const footprints: CrossSection[] = [];
    const gap = generationLimits.partGapMm;

    for (const { model, bytes } of sources) {
      let prepared: LandmarkSolid;

      try {
        prepared = PrepareLandmarkSolid(wasm, bytes, {
          sizeMm: options.sizeMm,
          nozzleMm: options.nozzleMm,
          rotationDeg: model.rotationDeg,
        });
      } catch (error) {
        if (error instanceof StlParseError) {
          throw CreateRpcError(
            apiErrorCodes.modelFailed,
            `Landmark model ${model.id} cannot be read (${error.reason})`,
          );
        }

        throw error;
      }

      scope.Track(prepared.solid);
      scope.Track(prepared.base);
      scope.Track(prepared.footprint);

      const footprint = scope.Track(
        wasm.CrossSection.ofPolygons(model.pieces.flat(), 'Positive'),
      );

      if (footprint.isEmpty()) {
        continue;
      }

      const [cx, cy] = model.centerMm;
      let groundMin = Infinity;
      let groundMax = -Infinity;

      for (const piece of model.pieces) {
        const ground = SampleGroundRange(piece[0], sampler, options.cellMm);

        groundMin = Math.min(groundMin, ground.min);
        groundMax = Math.max(groundMax, ground.max);
      }

      const plinthBottom = groundMin - buildingGeometry.embedMm;
      const placed = scope.Track(prepared.solid.translate(cx, cy, groundMax));
      const plinthSection = scope.Track(prepared.base.translate(cx, cy));
      const plinthExtruded = scope.Track(
        plinthSection.extrude(groundMax + plinthOverlapMm - plinthBottom),
      );
      const plinth = scope.Track(plinthExtruded.translate(0, 0, plinthBottom));
      const whole = scope.Track(placed.add(plinth));
      const grown = scope.Track(
        footprint.offset(landmarkModelLimits.columnGrowMm, 'Miter', 2),
      );
      const columnBottom = plinthBottom - 1;
      const columnTop = groundMax + prepared.heightMm + 1;
      const columnExtruded = scope.Track(
        grown.extrude(columnTop - columnBottom),
      );
      const column = scope.Track(columnExtruded.translate(0, 0, columnBottom));
      const kept = scope.Track(whole.intersect(column));

      if (!kept.isEmpty()) {
        // The plinth inside the column (a cut model keeps none past the cut),
        // grown by the gap
        const plinthGrown = scope.Track(
          scope
            .Track(plinthSection.offset(gap, 'Miter', 2))
            .intersect(scope.Track(grown.offset(gap, 'Miter', 2))),
        );
        const clearanceExtruded = scope.Track(
          plinthGrown.extrude(
            groundMax + plinthOverlapMm - plinthBottom + 2 * gap,
          ),
        );

        solids.push(kept);
        clearances.push(
          scope.Track(clearanceExtruded.translate(0, 0, plinthBottom - gap)),
        );
        footprints.push(footprint);
      }
    }

    if (solids.length === 0) {
      return null;
    }

    const cutter = scope.Track(wasm.Manifold.union(solids));
    const status = cutter.status();

    if (status !== 'NoError') {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        `Landmark models cutter is not a valid manifold (${status})`,
      );
    }

    return {
      cutter: scope.Release(cutter),
      clearance: scope.Release(scope.Track(wasm.Manifold.union(clearances))),
      footprint: scope.Release(
        scope.Track(wasm.CrossSection.union(footprints)),
      ),
      count: solids.length,
    };
  } finally {
    scope.Dispose();
  }
}

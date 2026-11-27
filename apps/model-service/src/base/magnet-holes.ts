import { CreateRpcError, type PlanePoint } from '@app/common';
import { apiErrorCodes, magnetGeometry } from '@app/contracts';
import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { WasmScope } from '../manifold/wasm-scope.js';

/**
 * How far a hole cutter reaches past the face it opens through, so the
 * cutter never shares a plane with that face.
 */
const holeOvershootMm = 1;

/**
 * Counter-clockwise polygon of one magnet hole. The vertices sit outside the
 * circle (radius r / cos(pi / n)), so every edge touches the circle and the
 * hole is never narrower than `holeDiameterMm`.
 */
export function MagnetHolePoints(center: PlanePoint): PlanePoint[] {
  const segments = magnetGeometry.holeSegments;
  const radius =
    magnetGeometry.holeDiameterMm / 2 / Math.cos(Math.PI / segments);

  return Array.from({ length: segments }, (_, index): PlanePoint => {
    const angle = (2 * Math.PI * index) / segments;

    return [
      center[0] + radius * Math.cos(angle),
      center[1] + radius * Math.sin(angle),
    ];
  });
}

/**
 * Cutter of the magnet holes: one prism per hole from `bottomZ` to `topZ`.
 * Returns a live manifold the caller must delete.
 */
export function BuildMagnetHoleCutter(
  wasm: ManifoldToplevel,
  centers: PlanePoint[],
  bottomZ: number,
  topZ: number,
): Manifold {
  const scope = new WasmScope();

  try {
    const section = scope.Track(
      wasm.CrossSection.ofPolygons(centers.map(MagnetHolePoints), 'Positive'),
    );
    const prism = scope.Track(section.extrude(topZ - bottomZ));

    return prism.translate([0, 0, bottomZ]);
  } finally {
    scope.Dispose();
  }
}

/**
 * Cut the magnet holes into the underside of the terrain body: blind holes
 * `holeDepthMm` deep, open at the bottom (z = 0). The body keeps genus 0.
 * Returns a new live manifold; the caller must delete it and `body`.
 */
export function CutMagnetHoles(
  wasm: ManifoldToplevel,
  body: Manifold,
  centers: PlanePoint[],
): Manifold {
  const cutter = BuildMagnetHoleCutter(
    wasm,
    centers,
    -holeOvershootMm,
    magnetGeometry.holeDepthMm,
  );

  try {
    return body.subtract(cutter);
  } finally {
    cutter.delete();
  }
}

/**
 * Lowest z every part other than the body must keep, so the terrain above a
 * magnet hole is at least `holeRoofMm` thick (0.01 mm of rounding allowed).
 */
export const magnetRoofTopMm =
  magnetGeometry.holeDepthMm + magnetGeometry.holeRoofMm - 0.01;

/**
 * Throw MODEL_FAILED when a part other than the body reaches down into the
 * roof over the magnet holes. Holds by construction (the minimum thickness
 * leaves room for the deepest cut from the top); this catches a regression.
 */
export function CheckMagnetRoof(role: string, solid: Manifold): void {
  const lowest = solid.boundingBox().min[2];

  if (lowest < magnetRoofTopMm) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Part ${role} reaches ${lowest.toFixed(3)} mm, into the roof over the magnet holes`,
    );
  }
}

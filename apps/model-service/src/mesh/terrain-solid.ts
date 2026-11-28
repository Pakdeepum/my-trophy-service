import { CreateRpcError, type PlanePoint, WasmScope } from '@app/common';
import { apiErrorCodes, generationLimits } from '@app/contracts';
import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import type { HeightGrid } from '../grid/grid-reader.js';
import {
  CreateSurfaceSampler,
  type SurfaceSampler,
} from './surface-sampler.js';
import type { VerticalScale } from './vertical-scale.js';

/**
 * Triangle mesh copied out of manifold-3d (plain arrays, no WASM handles).
 */
export interface SolidMesh {
  vertProperties: Float32Array;
  triVerts: Uint32Array;
  numProp: number;
  numVert: number;
  triangleCount: number;
  volume: number;
  boundingBox: { min: [number, number, number]; max: [number, number, number] };
}

const boundsToleranceMm = 0.01;

/**
 * Build a watertight terrain solid cut to a convex outline (mm, counter-clockwise,
 * centered on 0, 0), bottom at z = 0. Returns a live manifold the caller must delete.
 * Steps: outline prism of height 1, refine to the cell size, warp each top
 * vertex z to the terrain height under it (walls stay vertical), then
 * simplify (unless `options.simplify` is false).
 * Checks: valid, genus 0, footprint equal to the outline bounds, bottom at 0.
 */
export function BuildTerrainManifold(
  wasm: ManifoldToplevel,
  sampler: SurfaceSampler,
  outlineMm: PlanePoint[],
  cellMm: number,
  options: { simplify: boolean } = { simplify: true },
): Manifold {
  const scope = new WasmScope();

  try {
    const section = scope.Track(wasm.CrossSection.ofPolygons([outlineMm]));

    // A clockwise ring comes back empty with the default fill rule
    if (section.isEmpty() || section.area() <= 0) {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        'Frame outline is empty (must be counter-clockwise)',
      );
    }

    const prism = scope.Track(section.extrude(1));
    const refined = scope.Track(prism.refineToLength(cellMm));

    // The callback gets a view on the WASM heap: only plain math here
    const warped = scope.Track(
      refined.warpBatch((verts, count) => {
        for (let index = 0; index < count; index++) {
          const z = verts[index * 3 + 2];

          if (z <= 0) {
            continue;
          }

          verts[index * 3 + 2] =
            z * sampler(verts[index * 3], verts[index * 3 + 1]);
        }
      }),
    );
    const solid = options.simplify
      ? scope.Track(warped.simplify(generationLimits.simplifyToleranceMm))
      : warped;
    const status = solid.status();

    if (status !== 'NoError' || solid.isEmpty() || solid.genus() !== 0) {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        `Terrain solid is not a valid manifold (${status}, genus ${solid.genus()})`,
      );
    }

    CheckOutlineBounds(solid, outlineMm);

    return scope.Release(solid);
  } finally {
    scope.Dispose();
  }
}

/**
 * Throw MODEL_FAILED unless the solid's footprint matches the outline bounds
 * and its bottom sits at z = 0.
 */
function CheckOutlineBounds(solid: Manifold, outlineMm: PlanePoint[]): void {
  const box = solid.boundingBox();
  const xs = outlineMm.map((point) => point[0]);
  const ys = outlineMm.map((point) => point[1]);
  const expected = [
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs),
    Math.max(...ys),
  ];
  const actual = [box.min[0], box.min[1], box.max[0], box.max[1]];
  const boundsMatch =
    actual.every(
      (value, index) => Math.abs(value - expected[index]) <= boundsToleranceMm,
    ) && Math.abs(box.min[2]) <= boundsToleranceMm;

  if (!boundsMatch) {
    throw CreateRpcError(
      apiErrorCodes.modelFailed,
      `Terrain solid bounds ${actual.join(',')} do not match the outline`,
    );
  }
}

/**
 * Copy a manifold's mesh into plain arrays. Does not delete the manifold.
 */
export function ToSolidMesh(solid: Manifold): SolidMesh {
  const mesh = solid.getMesh();
  const box = solid.boundingBox();

  return {
    vertProperties: new Float32Array(mesh.vertProperties),
    triVerts: new Uint32Array(mesh.triVerts),
    numProp: mesh.numProp,
    numVert: mesh.numVert,
    triangleCount: solid.numTri(),
    volume: solid.volume(),
    boundingBox: {
      min: [box.min[0], box.min[1], box.min[2]],
      max: [box.max[0], box.max[1], box.max[2]],
    },
  };
}

/**
 * Build the terrain solid and copy it out as a plain mesh (body only, no parts).
 * Every WASM object is deleted before returning.
 */
export function BuildTerrainSolid(
  wasm: ManifoldToplevel,
  grid: HeightGrid,
  scale: VerticalScale,
  outlineMm: PlanePoint[],
  cellMm: number,
): SolidMesh {
  const solid = BuildTerrainManifold(
    wasm,
    CreateSurfaceSampler(grid, scale),
    outlineMm,
    cellMm,
  );

  try {
    const triangleCount = solid.numTri();

    if (triangleCount > generationLimits.maxTriangles) {
      throw CreateRpcError(
        apiErrorCodes.tooManyTriangles,
        `Terrain solid has ${triangleCount} triangles (limit ${generationLimits.maxTriangles})`,
        { triangleCount, limit: generationLimits.maxTriangles },
      );
    }

    return ToSolidMesh(solid);
  } finally {
    solid.delete();
  }
}

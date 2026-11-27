import { CreateRpcError, SampleBilinear, type PlanePoint } from '@app/common';
import { apiErrorCodes, generationLimits } from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import type { HeightGrid } from '../grid/grid-reader.js';
import { TopZ, type VerticalScale } from './vertical-scale.js';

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
 * centered on 0, 0), bottom at z = 0.
 * Steps: outline prism of height 1, refine to the cell size, warp each vertex
 * z by the terrain height under it (walls stay vertical), then simplify.
 * Every WASM object is deleted before returning.
 */
export function BuildTerrainSolid(
  wasm: ManifoldToplevel,
  grid: HeightGrid,
  scale: VerticalScale,
  outlineMm: PlanePoint[],
  cellMm: number,
): SolidMesh {
  const handles: Array<{ delete(): void }> = [];

  try {
    const section = wasm.CrossSection.ofPolygons([outlineMm]);

    handles.push(section);

    // A clockwise ring comes back empty with the default fill rule
    if (section.isEmpty() || section.area() <= 0) {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        'Frame outline is empty (must be counter-clockwise)',
      );
    }

    const prism = section.extrude(1);

    handles.push(prism);

    const refined = prism.refineToLength(cellMm);

    handles.push(refined);

    // The callback gets a view on the WASM heap: only plain math here
    const warped = refined.warpBatch((verts, count) => {
      for (let index = 0; index < count; index++) {
        const z = verts[index * 3 + 2];

        if (z <= 0) {
          continue;
        }

        const xMeters = verts[index * 3] / scale.scaleMmPerMeter;
        const yMeters = verts[index * 3 + 1] / scale.scaleMmPerMeter;
        const col = (xMeters - grid.originX) / grid.cellMeters;
        const row = (yMeters - grid.originY) / grid.cellMeters;
        const height = SampleBilinear(
          grid.heights,
          grid.cols,
          grid.rows,
          col,
          row,
        );

        verts[index * 3 + 2] = z * TopZ(scale, height);
      }
    });

    handles.push(warped);

    const solid = warped.simplify(generationLimits.simplifyToleranceMm);

    handles.push(solid);

    const status = solid.status();
    const triangleCount = solid.numTri();

    if (status !== 'NoError' || solid.isEmpty() || solid.genus() !== 0) {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        `Terrain solid is not a valid manifold (${status}, genus ${solid.genus()})`,
      );
    }

    if (triangleCount > generationLimits.maxTriangles) {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        `Terrain solid has ${triangleCount} triangles (limit ${generationLimits.maxTriangles})`,
      );
    }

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

    // The footprint must match the outline exactly and the bottom must sit at 0
    const boundsMatch =
      actual.every(
        (value, index) =>
          Math.abs(value - expected[index]) <= boundsToleranceMm,
      ) && Math.abs(box.min[2]) <= boundsToleranceMm;

    if (!boundsMatch) {
      throw CreateRpcError(
        apiErrorCodes.modelFailed,
        `Terrain solid bounds ${actual.join(',')} do not match the outline`,
      );
    }

    const mesh = solid.getMesh();

    return {
      vertProperties: new Float32Array(mesh.vertProperties),
      triVerts: new Uint32Array(mesh.triVerts),
      numProp: mesh.numProp,
      numVert: mesh.numVert,
      triangleCount,
      volume: solid.volume(),
      boundingBox: {
        min: [box.min[0], box.min[1], box.min[2]],
        max: [box.max[0], box.max[1], box.max[2]],
      },
    };
  } finally {
    for (const handle of handles) {
      handle.delete();
    }
  }
}

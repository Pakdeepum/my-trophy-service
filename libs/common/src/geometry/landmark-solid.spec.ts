import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { DecomposeSolid } from './decompose.js';
import {
  CleanLandmarkModel,
  LandmarkModelScale,
  PrepareLandmarkSolid,
} from './landmark-solid.js';
import { LoadManifold } from './manifold.service.js';
import { ParseStl, StlToManifold } from './stl-reader.js';

/**
 * Binary STL bytes of one or more shells, each from a manifold; a shell
 * with `flip` has its triangles in the opposite order (faces inward), as in
 * a broken model file.
 */
function ShellsToStl(
  shells: { manifold: Manifold; flip?: boolean }[],
): Uint8Array {
  const meshes = shells.map(({ manifold, flip }) => ({
    mesh: manifold.getMesh(),
    flip: flip === true,
  }));
  const count = meshes.reduce(
    (sum, { mesh }) => sum + mesh.triVerts.length / 3,
    0,
  );
  const bytes = new Uint8Array(84 + count * 50);
  const view = new DataView(bytes.buffer);
  let tri = 0;

  view.setUint32(80, count, true);

  for (const { mesh, flip } of meshes) {
    for (let index = 0; index < mesh.triVerts.length / 3; index++, tri++) {
      const corners = flip ? [0, 2, 1] : [0, 1, 2];

      corners.forEach((corner, slot) => {
        const vert = mesh.triVerts[index * 3 + corner];

        for (let axis = 0; axis < 3; axis++) {
          view.setFloat32(
            84 + tri * 50 + 12 + slot * 12 + axis * 4,
            mesh.vertProperties[vert * mesh.numProp + axis],
            true,
          );
        }
      });
    }
  }

  return bytes;
}

/**
 * Binary STL bytes of a manifold.
 */
function ToStl(manifold: Manifold): Uint8Array {
  return ShellsToStl([{ manifold }]);
}

describe('LandmarkModelScale', () => {
  it('fits the base side of the nozzle, unless the height is too tall', () => {
    expect(LandmarkModelScale([60, 40, 45], 100, 0.4)).toBeCloseTo(12 / 60, 9);
    expect(LandmarkModelScale([60, 40, 45], 200, 0.4)).toBeCloseTo(18 / 60, 9);
    expect(LandmarkModelScale([60, 40, 45], 100, 0.2)).toBeCloseTo(
      10.4 / 60,
      9,
    );
    expect(LandmarkModelScale([60, 40, 45], 200, 0.2)).toBeCloseTo(
      15.6 / 60,
      9,
    );
    expect(LandmarkModelScale([10, 10, 100], 100, 0.4)).toBeCloseTo(
      15 / 100,
      9,
    );

    // 18 mm wide would make it 16.5 mm tall, over the 15 mm limit
    expect(LandmarkModelScale([60, 40, 55], 200, 0.4)).toBeCloseTo(15 / 55, 9);
  });
});

describe('CleanLandmarkModel', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('joins overlapping shells and turns an inward shell outward', () => {
    // A hill, an inward terrace on it, and a spire standing on the terrace
    // (it floats above the hill while the terrace reads as a hole)
    const hill = wasm.Manifold.cube([10, 10, 10]);
    const terrace = wasm.Manifold.cube([6, 6, 3]).translate(2, 2, 9);
    const spire = wasm.Manifold.cube([2, 2, 8]).translate(4, 4, 11.5);
    const raw = StlToManifold(
      wasm,
      ParseStl(
        ShellsToStl([
          { manifold: hill },
          { manifold: terrace, flip: true },
          { manifold: spire },
        ]),
      ),
    );
    const clean = CleanLandmarkModel(wasm, raw, 200, 0.4);
    const pieces = DecomposeSolid(wasm, clean.solid);

    expect(clean.floatingCount).toBe(0);
    expect(pieces).toHaveLength(1);
    expect(clean.solid.volume()).toBeCloseTo(1000 + 6 * 6 * 2 + 2 * 2 * 7.5, 3);
    expect(clean.sizeUnits).toEqual([10, 10, 19.5]);

    for (const item of [hill, terrace, spire, raw, clean.solid, ...pieces]) {
      item.delete();
    }
  });

  it('leaves out a piece that does not reach the bottom', () => {
    const hill = wasm.Manifold.cube([10, 10, 10]);
    const cloud = wasm.Manifold.cube([2, 2, 2]).translate(4, 4, 15);
    const bytes = ShellsToStl([{ manifold: hill }, { manifold: cloud }]);
    const raw = StlToManifold(wasm, ParseStl(bytes));
    const clean = CleanLandmarkModel(wasm, raw, 100, 0.4);
    const prepared = PrepareLandmarkSolid(wasm, bytes, {
      sizeMm: 100,
      nozzleMm: 0.4,
      rotationDeg: 0,
    });

    expect(clean.floatingCount).toBe(1);
    expect(clean.solid.volume()).toBeCloseTo(1000, 3);
    expect(clean.sizeUnits).toEqual([10, 10, 10]);

    // The print size comes from the hill alone
    expect(prepared.heightMm).toBeCloseTo(12, 6);

    for (const item of [hill, cloud, raw, clean.solid, prepared.solid]) {
      item.delete();
    }

    prepared.base.delete();
    prepared.footprint.delete();
  });
});

describe('PrepareLandmarkSolid', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('scales, centers, turns and keeps a thick model as it is', () => {
    const box = wasm.Manifold.cube([60, 40, 30]).translate(100, 200, 5);
    const prepared = PrepareLandmarkSolid(wasm, ToStl(box), {
      sizeMm: 100,
      nozzleMm: 0.4,
      rotationDeg: 90,
    });
    const bounds = prepared.solid.boundingBox();

    // Turned 90° clockwise: the 12 mm side now runs north-south
    expect(prepared.scale).toBeCloseTo(12 / 60, 9);
    expect(prepared.heightMm).toBeCloseTo(6, 6);
    expect(bounds.min[0]).toBeCloseTo(-4, 4);
    expect(bounds.max[1]).toBeCloseTo(6, 4);
    expect(bounds.min[2]).toBeCloseTo(0, 6);
    expect(prepared.solid.volume()).toBeCloseTo(12 * 8 * 6, 3);
    expect(prepared.footprint.area()).toBeCloseTo(12 * 8, 3);
    expect(prepared.base.area()).toBeCloseTo(12 * 8, 3);

    box.delete();
    prepared.solid.delete();
    prepared.base.delete();
    prepared.footprint.delete();
  });

  it.each([
    // 2 units = 0.4 mm at 12 mm; it ends 0.9 to 1.35 mm wide
    { nozzleMm: 0.4 as const, baseMm: 12, min: 0.89, max: 1.36 },
    // 2 units = 0.35 mm at 10.4 mm; it ends 0.5 to 0.75 mm wide
    { nozzleMm: 0.2 as const, baseMm: 10.4, min: 0.49, max: 0.76 },
  ])(
    'grows a thin spire to the width of the $nozzleMm mm nozzle',
    ({ nozzleMm, baseMm, min, max }) => {
      const body = wasm.Manifold.cube([60, 60, 30], true).translate(0, 0, 15);
      const spire = wasm.Manifold.cylinder(30, 1, 1, 16).translate(0, 0, 30);
      const model = wasm.Manifold.union([body, spire]);
      const prepared = PrepareLandmarkSolid(wasm, ToStl(model), {
        sizeMm: 100,
        nozzleMm,
        rotationDeg: 0,
      });
      const scale = baseMm / 60;
      const spireSlice = prepared.solid.slice(45 * scale);
      const box = spireSlice.bounds();

      expect(box.max[0] - box.min[0]).toBeGreaterThanOrEqual(min);
      expect(box.max[0] - box.min[0]).toBeLessThanOrEqual(max);
      expect(prepared.heightMm).toBeCloseTo(60 * scale, 6);

      for (const item of [body, spire, model, spireSlice]) {
        item.delete();
      }

      prepared.solid.delete();
      prepared.base.delete();
      prepared.footprint.delete();
    },
  );
});

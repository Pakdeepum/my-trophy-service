import { LoadManifold, type PlanePoint } from '@app/common';
import type { ManifoldToplevel } from 'manifold-3d';
import type { SurfaceSampler } from '../mesh/surface-sampler.js';
import type { LandmarkModelMm } from './building-layer-reader.js';
import { BuildLandmarkModelsCutter } from './landmark-model-solids.js';

const flat: SurfaceSampler = () => 10;
const slope: SurfaceSampler = (x) => 10 + x * 0.1;

/**
 * Open counter-clockwise rectangle from (x0, y0) to (x1, y1), mm.
 */
function Rect(x0: number, y0: number, x1: number, y1: number): PlanePoint[] {
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
}

/**
 * Binary STL of an axis-aligned box (model units).
 */
function BoxStl(
  wasm: ManifoldToplevel,
  sx: number,
  sy: number,
  sz: number,
): Uint8Array {
  const box = wasm.Manifold.cube([sx, sy, sz]);
  const mesh = box.getMesh();
  const count = mesh.triVerts.length / 3;
  const bytes = new Uint8Array(84 + count * 50);
  const view = new DataView(bytes.buffer);

  view.setUint32(80, count, true);

  for (let tri = 0; tri < count; tri++) {
    for (let corner = 0; corner < 3; corner++) {
      const vert = mesh.triVerts[tri * 3 + corner];

      for (let axis = 0; axis < 3; axis++) {
        view.setFloat32(
          84 + tri * 50 + 12 + corner * 12 + axis * 4,
          mesh.vertProperties[vert * mesh.numProp + axis],
          true,
        );
      }
    }
  }

  box.delete();

  return bytes;
}

/**
 * A model centered at (cx, cy) whose layer footprint is the given pieces.
 */
function Model(
  cx: number,
  cy: number,
  pieces: PlanePoint[][][],
): LandmarkModelMm {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    storedPath: 'Base/landmark-models/00000000-0000-4000-8000-000000000001.stl',
    rotationDeg: 0,
    centerMm: [cx, cy],
    pieces,
  };
}

describe('BuildLandmarkModelsCutter', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('stands a model on the ground with a buried plinth', () => {
    // 60 x 40 x 30 units print 12 x 8 x 6 mm at 100 mm
    const result = BuildLandmarkModelsCutter(
      wasm,
      [
        {
          model: Model(7, 7, [[Rect(1, 3, 13, 11)]]),
          bytes: BoxStl(wasm, 60, 40, 30),
        },
      ],
      flat,
      { sizeMm: 100, nozzleMm: 0.4, cellMm: 0.5 },
    );
    const box = result?.cutter.boundingBox();

    expect(result?.count).toBe(1);
    expect(box?.min[2]).toBeCloseTo(9.4, 6);
    expect(box?.max[2]).toBeCloseTo(16, 6);
    expect(box?.min[0]).toBeCloseTo(1, 4);
    expect(result?.cutter.volume()).toBeCloseTo(12 * 8 * 6.6, 2);
    expect(result?.footprint.area()).toBeCloseTo(12 * 8, 4);

    // The clearance is the plinth (9.4 to 10.1) grown by the part gap
    const clearanceBox = result?.clearance.boundingBox();

    expect(clearanceBox?.min[2]).toBeCloseTo(9.4 - 0.001, 6);
    expect(clearanceBox?.max[2]).toBeCloseTo(10.1 + 0.001, 6);
    expect(clearanceBox?.min[0]).toBeCloseTo(1 - 0.001, 4);

    result?.cutter.delete();
    result?.footprint.delete();
    result?.clearance.delete();
  });

  it('sits on the highest ground and keeps inside the cut footprint', () => {
    // Only the west half of the footprint is left in the layer
    const result = BuildLandmarkModelsCutter(
      wasm,
      [
        {
          model: Model(0, 0, [[Rect(-6, -4, 0, 4)]]),
          bytes: BoxStl(wasm, 60, 40, 30),
        },
      ],
      slope,
      { sizeMm: 100, nozzleMm: 0.4, cellMm: 0.5 },
    );
    const box = result?.cutter.boundingBox();

    // Ground 9.4 to 10 under the west half
    expect(box?.min[2]).toBeCloseTo(9.4 - 0.6, 4);
    expect(box?.max[2]).toBeCloseTo(10 + 6, 4);
    expect(box?.max[0]).toBeLessThanOrEqual(0.02 + 1e-6);
    expect(result?.clearance.boundingBox().max[0]).toBeLessThanOrEqual(
      0.021 + 1e-6,
    );

    result?.cutter.delete();
    result?.footprint.delete();
    result?.clearance.delete();
  });

  it('fails on a file that is not a model', () => {
    expect(() =>
      BuildLandmarkModelsCutter(
        wasm,
        [
          {
            model: Model(0, 0, [[Rect(-1, -1, 1, 1)]]),
            bytes: new Uint8Array([1, 2, 3]),
          },
        ],
        flat,
        { sizeMm: 100, nozzleMm: 0.4, cellMm: 0.5 },
      ),
    ).toThrow();
    expect(
      BuildLandmarkModelsCutter(wasm, [], flat, {
        sizeMm: 100,
        nozzleMm: 0.4,
        cellMm: 0.5,
      }),
    ).toBeNull();
  });
});

import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { LandmarkModelScale, PrepareLandmarkSolid } from './landmark-solid.js';
import { LoadManifold } from './manifold.service.js';

/**
 * Binary STL bytes of a manifold.
 */
function ToStl(manifold: Manifold): Uint8Array {
  const mesh = manifold.getMesh();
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

  return bytes;
}

describe('LandmarkModelScale', () => {
  it('fits the longest base side, unless the height is too tall', () => {
    expect(LandmarkModelScale([60, 40, 45], 100)).toBeCloseTo(8 / 60, 9);
    expect(LandmarkModelScale([60, 40, 45], 200)).toBeCloseTo(12 / 60, 9);
    expect(LandmarkModelScale([10, 10, 100], 100)).toBeCloseTo(20 / 100, 9);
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
      rotationDeg: 90,
    });
    const bounds = prepared.solid.boundingBox();

    // Turned 90° clockwise: the 8 mm side now runs north-south
    expect(prepared.scale).toBeCloseTo(8 / 60, 9);
    expect(prepared.heightMm).toBeCloseTo(4, 6);
    expect(bounds.min[0]).toBeCloseTo(-8 / 3, 4);
    expect(bounds.max[1]).toBeCloseTo(4, 4);
    expect(bounds.min[2]).toBeCloseTo(0, 6);
    expect(prepared.solid.volume()).toBeCloseTo(8 * (16 / 3) * 4, 3);
    expect(prepared.footprint.area()).toBeCloseTo(8 * (16 / 3), 3);
    expect(prepared.base.area()).toBeCloseTo(8 * (16 / 3), 3);

    box.delete();
    prepared.solid.delete();
    prepared.base.delete();
    prepared.footprint.delete();
  });

  it('grows a thin spire to at least the print width', () => {
    const body = wasm.Manifold.cube([60, 60, 30], true).translate(0, 0, 15);
    const spire = wasm.Manifold.cylinder(30, 1, 1, 16).translate(0, 0, 30);
    const model = wasm.Manifold.union([body, spire]);
    const prepared = PrepareLandmarkSolid(wasm, ToStl(model), {
      sizeMm: 100,
      rotationDeg: 0,
    });
    const scale = 8 / 60;
    const spireSlice = prepared.solid.slice(45 * scale);
    const box = spireSlice.bounds();

    // The spire was 2 units = 0.27 mm wide
    expect(box.max[0] - box.min[0]).toBeGreaterThanOrEqual(0.79);
    expect(box.max[0] - box.min[0]).toBeLessThanOrEqual(1.25);
    expect(prepared.heightMm).toBeCloseTo(60 * scale, 6);

    for (const item of [body, spire, model, spireSlice]) {
      item.delete();
    }

    prepared.solid.delete();
    prepared.base.delete();
    prepared.footprint.delete();
  });
});

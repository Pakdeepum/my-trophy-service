import { RpcException } from '@nestjs/microservices';
import { LoadManifold } from '@app/common';
import { landmarkModelUpload } from '@app/contracts';
import type { ManifoldToplevel } from 'manifold-3d';
import { InspectLandmarkModel } from './landmark-inspect.js';

/**
 * Binary STL of an axis-aligned box from the origin to the size, or of its
 * first `keep` triangles.
 */
function BoxStl(sx: number, sy: number, sz: number, keep = 12): Uint8Array {
  const p = (x: number, y: number, z: number) => [x * sx, y * sy, z * sz];
  const quads = [
    [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)],
    [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)],
    [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
    [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)],
    [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)],
    [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)],
  ];
  const triangles = quads
    .flatMap(([a, b, c, d]) => [
      [a, b, c],
      [a, c, d],
    ])
    .slice(0, keep);
  const bytes = new Uint8Array(84 + triangles.length * 50);
  const view = new DataView(bytes.buffer);

  view.setUint32(80, triangles.length, true);
  triangles.forEach((triangle, tri) => {
    triangle.forEach((corner, index) => {
      corner.forEach((value, axis) => {
        view.setFloat32(
          84 + tri * 50 + 12 + index * 12 + axis * 4,
          value,
          true,
        );
      });
    });
  });

  return bytes;
}

/**
 * Binary STL of two boxes: `BoxStl(sx, sy, sz)` and a 1-unit cube whose
 * bottom is `gapZ` above the first box's top (it floats when gapZ > 0).
 */
function TwoBoxesStl(
  sx: number,
  sy: number,
  sz: number,
  gapZ: number,
): Uint8Array {
  const first = BoxStl(sx, sy, sz);
  const second = BoxStl(1, 1, 1);
  const secondView = new DataView(second.buffer);

  // Lift every z of the cube
  for (let tri = 0; tri < 12; tri++) {
    for (let corner = 0; corner < 3; corner++) {
      const offset = 84 + tri * 50 + 12 + corner * 12 + 8;

      secondView.setFloat32(
        offset,
        secondView.getFloat32(offset, true) + sz + gapZ,
        true,
      );
    }
  }

  const bytes = new Uint8Array(84 + 24 * 50);

  bytes.set(first.subarray(84), 84);
  bytes.set(second.subarray(84), 84 + 12 * 50);
  new DataView(bytes.buffer).setUint32(80, 24, true);

  return bytes;
}

/**
 * The `details.reason` of the INVALID_FILE error a call throws.
 */
function RejectReason(Run: () => unknown): unknown {
  try {
    Run();
  } catch (error) {
    if (error instanceof RpcException) {
      const payload = error.getError() as {
        code: string;
        details?: { reason?: string };
      };

      return payload.code === 'INVALID_FILE' ? payload.details?.reason : null;
    }

    throw error;
  }

  return 'accepted';
}

describe('InspectLandmarkModel', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('accepts a closed solid and reports its size', () => {
    expect(InspectLandmarkModel(wasm, BoxStl(4, 2, 7))).toEqual({
      triangleCount: 12,
      sizeUnits: [4, 2, 7],
    });
  });

  it('joins overlapping shells and rejects a floating piece', () => {
    // The cube sinks 0.5 into the box: one solid 7.5 tall
    expect(InspectLandmarkModel(wasm, TwoBoxesStl(4, 2, 7, -0.5))).toEqual({
      triangleCount: 24,
      sizeUnits: [4, 2, 7.5],
    });
    expect(
      RejectReason(() => InspectLandmarkModel(wasm, TwoBoxesStl(4, 2, 7, 2))),
    ).toBe('floatingParts');
  });

  it('rejects open meshes, other files and too many triangles', () => {
    const tooMany = new Uint8Array(
      84 + (landmarkModelUpload.maxTriangles + 1) * 50,
    );

    new DataView(tooMany.buffer).setUint32(
      80,
      landmarkModelUpload.maxTriangles + 1,
      true,
    );

    expect(
      RejectReason(() => InspectLandmarkModel(wasm, BoxStl(1, 1, 1, 10))),
    ).toBe('notManifold');
    expect(
      RejectReason(() =>
        InspectLandmarkModel(wasm, new TextEncoder().encode('not a model')),
      ),
    ).toBe('notStl');
    expect(RejectReason(() => InspectLandmarkModel(wasm, tooMany))).toBe(
      'tooManyTriangles',
    );
  });
});

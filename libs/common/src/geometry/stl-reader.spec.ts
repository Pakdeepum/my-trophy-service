import type { ManifoldToplevel } from 'manifold-3d';
import { LoadManifold } from './manifold.service.js';
import {
  BinaryStlTriangleCount,
  ParseStl,
  StlParseError,
  StlToManifold,
} from './stl-reader.js';

type Triangle = [number[], number[], number[]];

/**
 * The 12 outward triangles of an axis-aligned box from (0, 0, 0) to the size.
 */
function BoxTriangles(sx: number, sy: number, sz: number): Triangle[] {
  const p = (x: number, y: number, z: number) => [x * sx, y * sy, z * sz];
  const quads: Array<[number[], number[], number[], number[]]> = [
    [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)],
    [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)],
    [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
    [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)],
    [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)],
    [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)],
  ];

  return quads.flatMap(([a, b, c, d]) => [
    [a, b, c],
    [a, c, d],
  ]);
}

/**
 * Binary STL bytes of some triangles (zero normals).
 */
function BinaryStl(triangles: Triangle[]): Uint8Array {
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
 * ASCII STL bytes of some triangles.
 */
function AsciiStl(triangles: Triangle[]): Uint8Array {
  const facets = triangles.map(
    (triangle) =>
      `facet normal 0 0 0\n outer loop\n${triangle
        .map((corner) => `  vertex ${corner.join(' ')}`)
        .join('\n')}\n endloop\nendfacet`,
  );

  return new TextEncoder().encode(
    `solid test\n${facets.join('\n')}\nendsolid test\n`,
  );
}

describe('ParseStl', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('reads a binary box into a closed indexed mesh', () => {
    const bytes = BinaryStl(BoxTriangles(2, 3, 4));
    const parsed = ParseStl(bytes);
    const manifold = StlToManifold(wasm, parsed);

    expect(BinaryStlTriangleCount(bytes)).toBe(12);
    expect(parsed.triangleCount).toBe(12);
    expect(parsed.vertProperties.length).toBe(8 * 3);
    expect(manifold.status()).toBe('NoError');
    expect(manifold.volume()).toBeCloseTo(24, 6);
    manifold.delete();
  });

  it('reads an ASCII box', () => {
    const parsed = ParseStl(AsciiStl(BoxTriangles(1, 1, 1)));
    const manifold = StlToManifold(wasm, parsed);

    expect(parsed.triangleCount).toBe(12);
    expect(manifold.status()).toBe('NoError');
    manifold.delete();
  });

  it('rejects an open box as not manifold', () => {
    const parsed = ParseStl(BinaryStl(BoxTriangles(1, 1, 1).slice(2)));

    expect(() => StlToManifold(wasm, parsed)).toThrow(
      new StlParseError('notManifold'),
    );
  });

  it('rejects other files and empty ones', () => {
    const Reason = (bytes: Uint8Array) => {
      try {
        ParseStl(bytes);
      } catch (error) {
        return error instanceof StlParseError ? error.reason : 'other';
      }

      return 'none';
    };

    expect(Reason(new TextEncoder().encode('hello world'))).toBe('notStl');
    expect(Reason(BinaryStl([]))).toBe('empty');
    expect(Reason(new TextEncoder().encode('solid x\nendsolid x\n'))).toBe(
      'notStl',
    );
  });
});

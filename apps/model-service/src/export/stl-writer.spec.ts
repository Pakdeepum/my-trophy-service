import { CountBadEdges } from './mesh-check.js';
import {
  ConcatBinaryStl,
  EncodeBinaryStl,
  ParseBinaryStlIndexed,
} from './stl-writer.js';

// Tetrahedron with outward-facing (counter-clockwise) triangles
const tetraVerts = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
const tetraTris = new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]);

describe('EncodeBinaryStl', () => {
  it('writes header, count and 50 bytes per triangle', () => {
    const bytes = EncodeBinaryStl(
      new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      new Uint32Array([0, 1, 2]),
      3,
    );
    const view = new DataView(bytes.buffer);

    expect(bytes.byteLength).toBe(134);
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).not.toBe('solid');
    expect(view.getUint32(80, true)).toBe(1);
    expect(view.getFloat32(84 + 8, true)).toBeCloseTo(1);
  });

  it('round-trips a closed mesh', () => {
    const parsed = ParseBinaryStlIndexed(
      EncodeBinaryStl(tetraVerts, tetraTris, 3),
    );

    expect(parsed.vertProperties).toHaveLength(12);
    expect(parsed.triVerts).toHaveLength(12);
    expect(CountBadEdges(parsed.triVerts, 4)).toBe(0);
  });

  it('merges 0 and -0 and keeps the first-seen vertex order on a large mesh', () => {
    // A 300 x 300 grid of quads: 180,000 triangles, 90,601 shared vertices
    const side = 300;
    const verts: number[] = [];
    const tris: number[] = [];

    for (let row = 0; row <= side; row++) {
      for (let col = 0; col <= side; col++) {
        verts.push(col === 0 ? -0 : col, row, 0);
      }
    }

    for (let row = 0; row < side; row++) {
      for (let col = 0; col < side; col++) {
        const a = row * (side + 1) + col;

        tris.push(a, a + 1, a + side + 2, a, a + side + 2, a + side + 1);
      }
    }

    const parsed = ParseBinaryStlIndexed(
      EncodeBinaryStl(new Float32Array(verts), new Uint32Array(tris), 3),
    );

    expect(parsed.vertProperties).toHaveLength((side + 1) ** 2 * 3);
    expect(parsed.triVerts).toHaveLength(tris.length);
    expect(Array.from(parsed.triVerts.subarray(0, 6))).toEqual([
      0, 1, 2, 0, 2, 3,
    ]);
    expect(Object.is(parsed.vertProperties[0], 0)).toBe(true);
  });
});

describe('ConcatBinaryStl', () => {
  it('joins the triangles of several files as separate shells', () => {
    const tetra = EncodeBinaryStl(tetraVerts, tetraTris, 3);
    const moved = EncodeBinaryStl(
      tetraVerts.map((value, index) => (index % 3 === 0 ? value + 5 : value)),
      tetraTris,
      3,
    );
    const joined = ConcatBinaryStl([tetra, moved]);
    const parsed = ParseBinaryStlIndexed(joined);

    expect(joined.byteLength).toBe(84 + 8 * 50);
    expect(new DataView(joined.buffer).getUint32(80, true)).toBe(8);
    expect(parsed.vertProperties).toHaveLength(24);
    expect(CountBadEdges(parsed.triVerts, 8)).toBe(0);
    expect(() => ConcatBinaryStl([tetra.subarray(0, 100)])).toThrow();
  });
});

describe('CountBadEdges', () => {
  it('is 0 for a closed tetrahedron', () => {
    expect(CountBadEdges(tetraTris, 4)).toBe(0);
  });

  it('finds the open edges when a face is missing', () => {
    // The 3 edges around the missing face have no reverse edge
    expect(CountBadEdges(tetraTris.subarray(0, 9), 4)).toBe(3);
  });
});

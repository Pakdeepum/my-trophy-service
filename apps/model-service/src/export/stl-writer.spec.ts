import { CountBadEdges } from './mesh-check.js';
import { EncodeBinaryStl, ParseBinaryStlIndexed } from './stl-writer.js';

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

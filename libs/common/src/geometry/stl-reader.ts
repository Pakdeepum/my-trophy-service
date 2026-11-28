import type { Manifold, ManifoldToplevel } from 'manifold-3d';

const binaryHeaderBytes = 84;
const binaryTriangleBytes = 50;
const asciiVertexPattern =
  /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;

/**
 * Why an STL could not be read or turned into a solid.
 */
export type StlParseFailure = 'notStl' | 'empty' | 'notManifold';

/**
 * Thrown by `ParseStl` for a file that is not an STL or has no triangles,
 * and by `StlToManifold` for a mesh that is not a closed solid.
 */
export class StlParseError extends Error {
  constructor(readonly reason: StlParseFailure) {
    super(`STL parse failed: ${reason}`);
    this.name = 'StlParseError';
  }
}

/**
 * An STL as an indexed mesh: vertices with identical positions are merged.
 */
export interface ParsedStl {
  vertProperties: Float32Array;
  triVerts: Uint32Array;
  triangleCount: number;
}

/**
 * Triangle count of a binary STL, or null when the size does not match the
 * count in its header (then it is ASCII or not an STL).
 */
export function BinaryStlTriangleCount(bytes: Uint8Array): number | null {
  if (bytes.byteLength < binaryHeaderBytes) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(80, true);

  return bytes.byteLength === binaryHeaderBytes + count * binaryTriangleBytes
    ? count
    : null;
}

/**
 * Corner positions of an ASCII STL (9 numbers per triangle), or null when
 * the text is not an ASCII STL.
 */
function AsciiCorners(bytes: Uint8Array): number[] | null {
  const text = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength,
  ).toString('latin1');

  if (!/^\s*solid\b/.test(text) || !text.includes('facet')) {
    return null;
  }

  const corners: number[] = [];

  for (const match of text.matchAll(asciiVertexPattern)) {
    corners.push(Number(match[1]), Number(match[2]), Number(match[3]));
  }

  return corners.length % 9 === 0 ? corners : null;
}

/**
 * Corner positions of a binary STL (9 numbers per triangle). The normals
 * and attribute bytes are skipped.
 */
function BinaryCorners(bytes: Uint8Array, count: number): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const corners = new Float32Array(count * 9);

  for (let tri = 0; tri < count; tri++) {
    const base = binaryHeaderBytes + tri * binaryTriangleBytes + 12;

    for (let value = 0; value < 9; value++) {
      corners[tri * 9 + value] = view.getFloat32(base + value * 4, true);
    }
  }

  return corners;
}

/**
 * Read a binary or ASCII STL into an indexed mesh. Corners with exactly the
 * same float32 position share one vertex, so a watertight STL becomes a
 * closed mesh. Throws `StlParseError` (`notStl`, `empty`).
 */
export function ParseStl(bytes: Uint8Array): ParsedStl {
  const binaryCount = BinaryStlTriangleCount(bytes);
  let corners: ArrayLike<number> | null =
    binaryCount === null ? null : BinaryCorners(bytes, binaryCount);

  // A binary header may start with "solid" too, so the size check goes first
  if (!corners) {
    corners = AsciiCorners(bytes);
  }

  if (!corners) {
    throw new StlParseError('notStl');
  }

  const triangleCount = corners.length / 9;

  if (triangleCount === 0) {
    throw new StlParseError('empty');
  }

  for (let index = 0; index < corners.length; index++) {
    if (!Number.isFinite(corners[index])) {
      throw new StlParseError('notStl');
    }
  }

  const positions = new Float32Array(corners);
  const keyView = new Uint32Array(positions.buffer);
  const indexByKey = new Map<string, number>();
  const vertices: number[] = [];
  const triVerts = new Uint32Array(triangleCount * 3);

  // Merge corners by their exact float32 bits
  for (let corner = 0; corner < triangleCount * 3; corner++) {
    const at = corner * 3;
    const key = `${keyView[at]},${keyView[at + 1]},${keyView[at + 2]}`;
    let index = indexByKey.get(key);

    if (index === undefined) {
      index = vertices.length / 3;
      indexByKey.set(key, index);
      vertices.push(positions[at], positions[at + 1], positions[at + 2]);
    }

    triVerts[corner] = index;
  }

  return {
    vertProperties: new Float32Array(vertices),
    triVerts,
    triangleCount,
  };
}

/**
 * Manifold of a parsed STL. Open edges whose ends lie within the mesh
 * tolerance are merged first (`Mesh.merge`). Throws `StlParseError`
 * (`notManifold`) for a mesh that is not watertight or crosses itself, and
 * (`empty`) for one without volume. The caller deletes the manifold.
 */
export function StlToManifold(
  wasm: ManifoldToplevel,
  parsed: ParsedStl,
): Manifold {
  const mesh = new wasm.Mesh({
    numProp: 3,
    vertProperties: parsed.vertProperties,
    triVerts: parsed.triVerts,
  });
  let manifold: Manifold;

  mesh.merge();

  // manifold-3d throws a ManifoldError for a mesh that is not a solid
  try {
    manifold = new wasm.Manifold(mesh);
  } catch {
    throw new StlParseError('notManifold');
  }

  if (manifold.status() !== 'NoError') {
    manifold.delete();
    throw new StlParseError('notManifold');
  }

  if (manifold.isEmpty() || manifold.volume() <= 0) {
    manifold.delete();
    throw new StlParseError('empty');
  }

  return manifold;
}

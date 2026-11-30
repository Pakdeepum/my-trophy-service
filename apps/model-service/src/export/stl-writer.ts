const headerBytes = 80;
const triangleBytes = 50;

/**
 * Encode an indexed triangle mesh as binary STL (little-endian).
 * Header text does not start with "solid", so readers never mistake it for ASCII STL.
 * Positions are the first 3 properties of each vertex.
 */
export function EncodeBinaryStl(
  vertProperties: Float32Array,
  triVerts: Uint32Array,
  numProp: number,
): Uint8Array {
  const triangleCount = triVerts.length / 3;
  const bytes = new Uint8Array(headerBytes + 4 + triangleCount * triangleBytes);
  const view = new DataView(bytes.buffer);
  const header = new TextEncoder().encode('MyTrophy binary STL');

  bytes.set(header.subarray(0, headerBytes), 0);
  view.setUint32(headerBytes, triangleCount, true);

  let offset = headerBytes + 4;

  for (let tri = 0; tri < triangleCount; tri++) {
    const a = triVerts[tri * 3] * numProp;
    const b = triVerts[tri * 3 + 1] * numProp;
    const c = triVerts[tri * 3 + 2] * numProp;
    const abx = vertProperties[b] - vertProperties[a];
    const aby = vertProperties[b + 1] - vertProperties[a + 1];
    const abz = vertProperties[b + 2] - vertProperties[a + 2];
    const acx = vertProperties[c] - vertProperties[a];
    const acy = vertProperties[c + 1] - vertProperties[a + 1];
    const acz = vertProperties[c + 2] - vertProperties[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const length = Math.hypot(nx, ny, nz);
    const inverse = length > 0 ? 1 / length : 0;

    view.setFloat32(offset, nx * inverse, true);
    view.setFloat32(offset + 4, ny * inverse, true);
    view.setFloat32(offset + 8, nz * inverse, true);
    offset += 12;

    for (const vertex of [a, b, c]) {
      view.setFloat32(offset, vertProperties[vertex], true);
      view.setFloat32(offset + 4, vertProperties[vertex + 1], true);
      view.setFloat32(offset + 8, vertProperties[vertex + 2], true);
      offset += 12;
    }

    // Attribute byte count
    view.setUint16(offset, 0, true);
    offset += 2;
  }

  return bytes;
}

/**
 * Join binary STL files into one: the same triangles in file order, each
 * file's mesh staying its own shell. A slicer can split the result back into
 * its connected pieces. Header and normals are copied as they are.
 */
export function ConcatBinaryStl(stls: Uint8Array[]): Uint8Array {
  const counts = stls.map((stl) => {
    const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
    const count = view.getUint32(headerBytes, true);

    if (stl.byteLength < headerBytes + 4 + count * triangleBytes) {
      throw new Error('Truncated binary STL');
    }

    return count;
  });
  const total = counts.reduce((sum, count) => sum + count, 0);
  const bytes = new Uint8Array(headerBytes + 4 + total * triangleBytes);
  const header = new TextEncoder().encode('MyTrophy binary STL');
  let offset = headerBytes + 4;

  bytes.set(header.subarray(0, headerBytes), 0);
  new DataView(bytes.buffer).setUint32(headerBytes, total, true);
  stls.forEach((stl, index) => {
    const length = counts[index] * triangleBytes;

    bytes.set(stl.subarray(headerBytes + 4, headerBytes + 4 + length), offset);
    offset += length;
  });

  return bytes;
}

/**
 * Mix the float32 bit patterns of a position into a hash.
 */
function HashPosition(x: number, y: number, z: number): number {
  let hash =
    Math.imul(x, 0x9e3779b1) ^
    Math.imul(y, 0x85ebca77) ^
    Math.imul(z, 0xc2b2ae3d);

  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x45d9f3b);
  hash ^= hash >>> 16;

  return hash >>> 0;
}

/**
 * Bit pattern of a little-endian float32; -0 (the sign bit alone) reads as 0.
 */
function ReadFloatBits(view: DataView, offset: number): number {
  const bits = view.getUint32(offset, true);

  return bits === 0x80000000 ? 0 : bits;
}

/**
 * Read a binary STL into an indexed mesh, merging vertices with identical
 * positions (0 and -0 count as the same). Vertices are numbered in the order
 * they first appear. An open-addressing table on the float32 bit patterns
 * keeps it fast on meshes of millions of triangles (the GLB reads every part
 * STL of a model).
 */
export function ParseBinaryStlIndexed(bytes: Uint8Array): {
  vertProperties: Float32Array;
  triVerts: Uint32Array;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triangleCount = view.getUint32(headerBytes, true);

  if (bytes.byteLength < headerBytes + 4 + triangleCount * triangleBytes) {
    throw new Error('Truncated binary STL');
  }

  const cornerCount = triangleCount * 3;
  const positionBits = new Uint32Array(cornerCount * 3);
  const triVerts = new Uint32Array(cornerCount);
  let tableSize = 1024;

  while (tableSize < triangleCount) {
    tableSize *= 2;
  }

  let table = new Int32Array(tableSize).fill(-1);
  let vertexCount = 0;
  let offset = headerBytes + 4;

  /**
   * Put a vertex into the table (linear probing).
   */
  const Insert = (target: Int32Array, vertex: number): void => {
    const mask = target.length - 1;
    let slot =
      HashPosition(
        positionBits[vertex * 3],
        positionBits[vertex * 3 + 1],
        positionBits[vertex * 3 + 2],
      ) & mask;

    while (target[slot] !== -1) {
      slot = (slot + 1) & mask;
    }

    target[slot] = vertex;
  };

  for (let tri = 0; tri < triangleCount; tri++) {
    offset += 12;

    for (let corner = 0; corner < 3; corner++) {
      const x = ReadFloatBits(view, offset);
      const y = ReadFloatBits(view, offset + 4);
      const z = ReadFloatBits(view, offset + 8);
      const mask = table.length - 1;
      let slot = HashPosition(x, y, z) & mask;
      let index = -1;

      while (table[slot] !== -1) {
        const vertex = table[slot];

        if (
          positionBits[vertex * 3] === x &&
          positionBits[vertex * 3 + 1] === y &&
          positionBits[vertex * 3 + 2] === z
        ) {
          index = vertex;
          break;
        }

        slot = (slot + 1) & mask;
      }

      if (index === -1) {
        index = vertexCount++;
        positionBits[index * 3] = x;
        positionBits[index * 3 + 1] = y;
        positionBits[index * 3 + 2] = z;
        table[slot] = index;

        // Keep the table at most half full
        if (vertexCount * 2 > table.length) {
          table = new Int32Array(table.length * 2).fill(-1);

          for (let vertex = 0; vertex < vertexCount; vertex++) {
            Insert(table, vertex);
          }
        }
      }

      triVerts[tri * 3 + corner] = index;
      offset += 12;
    }

    offset += 2;
  }

  return {
    vertProperties: new Float32Array(
      positionBits.slice(0, vertexCount * 3).buffer,
    ),
    triVerts,
  };
}

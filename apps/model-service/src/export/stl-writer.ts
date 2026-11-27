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
 * Read a binary STL into an indexed mesh, merging vertices with identical positions.
 * Used by tests and the STL check script.
 */
export function ParseBinaryStlIndexed(bytes: Uint8Array): {
  vertProperties: Float32Array;
  triVerts: Uint32Array;
} {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const triangleCount = view.getUint32(headerBytes, true);
  const positions: number[] = [];
  const indexByKey = new Map<string, number>();
  const triVerts = new Uint32Array(triangleCount * 3);
  let offset = headerBytes + 4;

  for (let tri = 0; tri < triangleCount; tri++) {
    offset += 12;

    for (let corner = 0; corner < 3; corner++) {
      const x = view.getFloat32(offset, true);
      const y = view.getFloat32(offset + 4, true);
      const z = view.getFloat32(offset + 8, true);
      const key = `${x},${y},${z}`;
      let index = indexByKey.get(key);

      if (index === undefined) {
        index = positions.length / 3;
        indexByKey.set(key, index);
        positions.push(x, y, z);
      }

      triVerts[tri * 3 + corner] = index;
      offset += 12;
    }

    offset += 2;
  }

  return { vertProperties: new Float32Array(positions), triVerts };
}

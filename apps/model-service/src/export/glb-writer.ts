/**
 * One mesh of a GLB scene, in model coordinates (mm, Z up).
 * - `positions`: x, y, z per vertex.
 * - `offset`: where the mesh is placed in the scene (mm, Z up).
 * - `color`: the filament hex (`#rrggbb`, sRGB).
 */
export interface GlbMesh {
  name: string;
  color: string;
  positions: Float32Array;
  triVerts: Uint32Array;
  offset: [number, number, number];
}

const glbMagic = 0x46546c67;
const jsonChunkType = 0x4e4f534a;
const binChunkType = 0x004e4942;
const floatComponent = 5126;
const uintComponent = 5125;
const arrayBufferTarget = 34962;
const elementBufferTarget = 34963;
const metersPerMm = 0.001;

/**
 * sRGB channel (0–255) to the linear value glTF wants in `baseColorFactor`.
 */
function SrgbToLinear(channel: number): number {
  const value = channel / 255;

  return value <= 0.04045
    ? value / 12.92
    : Math.pow((value + 0.055) / 1.055, 2.4);
}

/**
 * Linear RGBA of a `#rrggbb` color, opaque.
 */
function LinearColor(hex: string): [number, number, number, number] {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) {
    throw new Error(`Invalid mesh color: ${hex}`);
  }

  const channels = [1, 3, 5].map((start) =>
    SrgbToLinear(parseInt(hex.slice(start, start + 2), 16)),
  );

  return [
    Number(channels[0].toFixed(6)),
    Number(channels[1].toFixed(6)),
    Number(channels[2].toFixed(6)),
    1,
  ];
}

/**
 * Model point (mm, Z up) to glTF (meters, Y up): x stays, the model's z is
 * up, the model's y (north) points away from the viewer (-z). A rotation, so
 * the triangle winding stays counter-clockwise.
 */
function ToGltf(
  positions: Float32Array,
  offset: [number, number, number],
): { values: Float32Array; min: number[]; max: number[] } {
  const values = new Float32Array(positions.length);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];

  for (let index = 0; index < positions.length; index += 3) {
    values[index] = (positions[index] + offset[0]) * metersPerMm;
    values[index + 1] = (positions[index + 2] + offset[2]) * metersPerMm;
    values[index + 2] = -(positions[index + 1] + offset[1]) * metersPerMm;
  }

  // Bounds from the stored float32 values, as the spec requires
  for (let index = 0; index < values.length; index += 3) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], values[index + axis]);
      max[axis] = Math.max(max[axis], values[index + axis]);
    }
  }

  return { values, min, max };
}

/**
 * Bytes to the next multiple of 4.
 */
function Padded(bytes: number): number {
  return Math.ceil(bytes / 4) * 4;
}

/**
 * Encode meshes as one binary glTF 2.0 file (GLB), written by hand.
 * - One node per mesh, named after it, at the scene root; one material per
 *   mesh with its color (linear), metallic 0.
 * - Meters and Y up (glTF), so Blender imports it at real size.
 * - Positions and 32-bit indices only. Without a normal attribute the spec
 *   asks for flat normals.
 */
export function EncodeGlb(meshes: GlbMesh[], sceneName: string): Uint8Array {
  if (meshes.length === 0) {
    throw new Error('A GLB file needs at least one mesh');
  }

  const converted = meshes.map((mesh) => ToGltf(mesh.positions, mesh.offset));
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  let binBytes = 0;

  converted.forEach((points, index) => {
    const positionBytes = points.values.byteLength;
    const indexBytes = meshes[index].triVerts.byteLength;

    bufferViews.push(
      {
        buffer: 0,
        byteOffset: binBytes,
        byteLength: positionBytes,
        target: arrayBufferTarget,
      },
      {
        buffer: 0,
        byteOffset: binBytes + positionBytes,
        byteLength: indexBytes,
        target: elementBufferTarget,
      },
    );
    accessors.push(
      {
        bufferView: index * 2,
        componentType: floatComponent,
        count: points.values.length / 3,
        type: 'VEC3',
        min: points.min,
        max: points.max,
      },
      {
        bufferView: index * 2 + 1,
        componentType: uintComponent,
        count: meshes[index].triVerts.length,
        type: 'SCALAR',
      },
    );

    // Both views are multiples of 4 bytes (float32 and uint32)
    binBytes += positionBytes + indexBytes;
  });

  const json = JSON.stringify({
    asset: { version: '2.0', generator: 'MyTrophy' },
    scene: 0,
    scenes: [{ name: sceneName, nodes: meshes.map((_, index) => index) }],
    nodes: meshes.map((mesh, index) => ({ name: mesh.name, mesh: index })),
    meshes: meshes.map((mesh, index) => ({
      name: mesh.name,
      primitives: [
        {
          attributes: { POSITION: index * 2 },
          indices: index * 2 + 1,
          material: index,
        },
      ],
    })),
    materials: meshes.map((mesh) => ({
      name: mesh.name,
      pbrMetallicRoughness: {
        baseColorFactor: LinearColor(mesh.color),
        metallicFactor: 0,
      },
    })),
    accessors,
    bufferViews,
    buffers: [{ byteLength: binBytes }],
  });
  const jsonBytes = new TextEncoder().encode(json);
  const jsonChunkBytes = Padded(jsonBytes.byteLength);
  const binChunkBytes = Padded(binBytes);
  const total = 12 + 8 + jsonChunkBytes + 8 + binChunkBytes;
  const glb = new Uint8Array(total);
  const view = new DataView(glb.buffer);

  view.setUint32(0, glbMagic, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonChunkBytes, true);
  view.setUint32(16, jsonChunkType, true);
  glb.set(jsonBytes, 20);

  // The JSON chunk is padded with spaces
  glb.fill(0x20, 20 + jsonBytes.byteLength, 20 + jsonChunkBytes);

  let offset = 20 + jsonChunkBytes;

  view.setUint32(offset, binChunkBytes, true);
  view.setUint32(offset + 4, binChunkType, true);
  offset += 8;
  converted.forEach((points, index) => {
    const indices = meshes[index].triVerts;

    glb.set(
      new Uint8Array(
        points.values.buffer,
        points.values.byteOffset,
        points.values.byteLength,
      ),
      offset,
    );
    offset += points.values.byteLength;
    glb.set(
      new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength),
      offset,
    );
    offset += indices.byteLength;
  });

  return glb;
}

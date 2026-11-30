import { EncodeGlb } from './glb-writer.js';

interface ParsedGlb {
  json: {
    asset: { version: string };
    scenes: Array<{ nodes: number[] }>;
    nodes: Array<{ name: string; mesh: number }>;
    meshes: Array<{
      primitives: Array<{
        attributes: { POSITION: number };
        indices: number;
        material: number;
      }>;
    }>;
    materials: Array<{
      pbrMetallicRoughness: {
        baseColorFactor: number[];
        metallicFactor: number;
      };
    }>;
    accessors: Array<{
      bufferView: number;
      count: number;
      min?: number[];
      max?: number[];
    }>;
    bufferViews: Array<{ byteOffset: number; byteLength: number }>;
    buffers: Array<{ byteLength: number }>;
  };
  bin: Uint8Array;
}

/**
 * Split a GLB into its JSON and binary chunks, checking the header.
 */
function ParseGlb(glb: Uint8Array): ParsedGlb {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);

  expect(view.getUint32(0, true)).toBe(0x46546c67);
  expect(view.getUint32(4, true)).toBe(2);
  expect(view.getUint32(8, true)).toBe(glb.byteLength);

  const jsonBytes = view.getUint32(12, true);

  expect(jsonBytes % 4).toBe(0);
  expect(view.getUint32(16, true)).toBe(0x4e4f534a);

  const json = JSON.parse(
    new TextDecoder().decode(glb.subarray(20, 20 + jsonBytes)),
  ) as ParsedGlb['json'];
  const binStart = 20 + jsonBytes;
  const binBytes = view.getUint32(binStart, true);

  expect(view.getUint32(binStart + 4, true)).toBe(0x004e4942);

  return { json, bin: glb.subarray(binStart + 8, binStart + 8 + binBytes) };
}

// One triangle in the XY plane at z = 2 mm
const triangle = {
  positions: new Float32Array([0, 0, 2, 10, 0, 2, 0, 20, 2]),
  triVerts: new Uint32Array([0, 1, 2]),
};

describe('EncodeGlb', () => {
  it('writes meters, Y up, one node and material per mesh', () => {
    const { json, bin } = ParseGlb(
      EncodeGlb(
        [
          {
            name: 'Base',
            color: '#000000',
            ...triangle,
            offset: [0, 0, 0],
          },
          {
            name: 'Terrain - Beige',
            color: '#ffffff',
            ...triangle,
            offset: [0, 0, 6.4],
          },
        ],
        'MyTrophy',
      ),
    );

    expect(json.asset.version).toBe('2.0');
    expect(json.scenes[0].nodes).toEqual([0, 1]);
    expect(json.nodes.map((node) => node.name)).toEqual([
      'Base',
      'Terrain - Beige',
    ]);
    expect(json.materials[0].pbrMetallicRoughness.baseColorFactor).toEqual([
      0, 0, 0, 1,
    ]);
    expect(json.materials[1].pbrMetallicRoughness.baseColorFactor).toEqual([
      1, 1, 1, 1,
    ]);
    expect(json.materials[1].pbrMetallicRoughness.metallicFactor).toBe(0);
    expect(json.buffers[0].byteLength).toBe(bin.byteLength);

    // Second mesh: model z 2 + 6.4 mm is glTF y 0.0084 m; model y 20 mm is glTF z -0.02 m
    const accessor =
      json.accessors[json.meshes[1].primitives[0].attributes.POSITION];
    const positionView = json.bufferViews[accessor.bufferView];
    const positions = new Float32Array(
      bin.slice(
        positionView.byteOffset,
        positionView.byteOffset + positionView.byteLength,
      ).buffer,
    );

    expect(accessor.count).toBe(3);
    expect(positions[1]).toBeCloseTo(0.0084, 6);
    expect(positions[8]).toBeCloseTo(-0.02, 6);
    expect(accessor.min?.[2]).toBeCloseTo(-0.02, 6);
    expect(accessor.max?.[0]).toBeCloseTo(0.01, 6);

    const indexAccessor = json.accessors[json.meshes[1].primitives[0].indices];
    const indexView = json.bufferViews[indexAccessor.bufferView];

    expect(
      Array.from(
        new Uint32Array(
          bin.slice(
            indexView.byteOffset,
            indexView.byteOffset + indexView.byteLength,
          ).buffer,
        ),
      ),
    ).toEqual([0, 1, 2]);
  });

  it('converts sRGB colors to linear', () => {
    const { json } = ParseGlb(
      EncodeGlb(
        [{ name: 'Red', color: '#ff8000', ...triangle, offset: [0, 0, 0] }],
        'MyTrophy',
      ),
    );
    const [red, green, blue] =
      json.materials[0].pbrMetallicRoughness.baseColorFactor;

    expect(red).toBe(1);
    expect(green).toBeCloseTo(0.2158, 3);
    expect(blue).toBe(0);
  });

  it('rejects an empty scene and a bad color', () => {
    expect(() => EncodeGlb([], 'x')).toThrow();
    expect(() =>
      EncodeGlb(
        [{ name: 'x', color: 'red', ...triangle, offset: [0, 0, 0] }],
        'x',
      ),
    ).toThrow();
  });
});

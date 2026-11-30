import { LoadManifold } from '@app/common';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { strFromU8, unzipSync } from 'fflate';
import type { ManifoldToplevel } from 'manifold-3d';
import { ParseBinaryStlIndexed, EncodeBinaryStl } from './stl-writer.js';
import { EncodeStlZip } from './stl-zip.js';
import { EncodeThreeMf, type ThreeMfPart } from './threemf-writer.js';

interface ParsedObject {
  id: string;
  name: string;
  pid?: string;
  pindex?: string;
  mesh?: {
    vertices: { vertex: Array<{ x: string; y: string; z: string }> };
    triangles: { triangle: Array<{ v1: string; v2: string; v3: string }> };
  };
  components?: { component: Array<{ objectid: string }> };
}

const repeated = new Set([
  'vertex',
  'triangle',
  'base',
  'object',
  'component',
  'item',
]);

/**
 * Plain mesh of a manifold-3d cube.
 */
function CubePart(
  wasm: ManifoldToplevel,
  name: string,
  color: string,
  offsetZ: number,
): ThreeMfPart {
  const cube = wasm.Manifold.cube([10, 10, 2]).translate(0, 0, offsetZ);

  try {
    const mesh = cube.getMesh();

    return {
      name,
      color,
      vertProperties: new Float32Array(mesh.vertProperties),
      triVerts: new Uint32Array(mesh.triVerts),
      numProp: mesh.numProp,
      numVert: mesh.numVert,
    };
  } finally {
    cube.delete();
  }
}

describe('EncodeThreeMf', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('writes a valid 3MF with colored parts under one parent object', async () => {
    const parts = [
      CubePart(wasm, 'Terrain', '#c9b38f', 0),
      CubePart(wasm, 'Route & "edge"', '#D32F2F', 2),
    ];
    const entries = unzipSync(await EncodeThreeMf(parts, 'MyTrophy'));

    expect(Object.keys(entries).sort()).toEqual([
      '3D/3dmodel.model',
      '[Content_Types].xml',
      '_rels/.rels',
    ]);

    const xml = strFromU8(entries['3D/3dmodel.model']);

    expect(XMLValidator.validate(xml)).toBe(true);

    const parsed = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '',
      isArray: (name) => repeated.has(name),
    }).parse(xml) as {
      model: {
        unit: string;
        resources: {
          basematerials: {
            base: Array<{ name: string; displaycolor: string }>;
          };
          object: ParsedObject[];
        };
        build: { item: Array<{ objectid: string }> };
      };
    };
    const { model } = parsed;
    const objects = model.resources.object;
    const parent = objects[2];

    expect(model.unit).toBe('millimeter');
    expect(
      model.resources.basematerials.base.map((base) => base.displaycolor),
    ).toEqual(['#C9B38F', '#D32F2F']);
    expect(objects.map((object) => object.id)).toEqual(['2', '3', '4']);
    expect(objects[1].name).toBe('Route & "edge"');
    expect(objects[1].pindex).toBe('1');
    expect(parent.mesh).toBeUndefined();
    expect(parent.components?.component.map((item) => item.objectid)).toEqual([
      '2',
      '3',
    ]);
    expect(model.build.item.map((item) => item.objectid)).toEqual(['4']);

    // Each part mesh reloads as a valid solid at its original place
    for (const [index, object] of objects.slice(0, 2).entries()) {
      const vertices = object.mesh?.vertices.vertex ?? [];
      const triangles = object.mesh?.triangles.triangle ?? [];
      const solid = new wasm.Manifold(
        new wasm.Mesh({
          numProp: 3,
          vertProperties: new Float32Array(
            vertices.flatMap((vertex) => [+vertex.x, +vertex.y, +vertex.z]),
          ),
          triVerts: new Uint32Array(
            triangles.flatMap((tri) => [+tri.v1, +tri.v2, +tri.v3]),
          ),
        }),
      );

      try {
        expect(solid.status()).toBe('NoError');
        expect(solid.volume()).toBeCloseTo(200, 3);
        expect(solid.boundingBox().min[2]).toBeCloseTo(index * 2, 4);
      } finally {
        solid.delete();
      }
    }
  });

  it('writes the description metadata only when given', async () => {
    const part = CubePart(wasm, 'Terrain', '#c9b38f', 0);
    const withText = strFromU8(
      unzipSync(await EncodeThreeMf([part], 'MyTrophy', 'Data © OSM & co'))[
        '3D/3dmodel.model'
      ],
    );
    const without = strFromU8(
      unzipSync(await EncodeThreeMf([part], 'MyTrophy'))['3D/3dmodel.model'],
    );

    expect(withText).toContain(
      '<metadata name="Description">Data © OSM &amp; co</metadata>',
    );
    expect(without).not.toContain('name="Description"');
  });

  it('writes a separate object as its own uncolored build item (the base)', async () => {
    const parts = [
      CubePart(wasm, 'Terrain', '#c9b38f', 0),
      CubePart(wasm, 'Route', '#D32F2F', 2),
    ];
    const { color: _color, ...baseMesh } = CubePart(wasm, 'Base', '#000000', 0);
    const xml = strFromU8(
      unzipSync(
        await EncodeThreeMf(parts, 'MyTrophy', undefined, [
          { ...baseMesh, offset: [20.5, 0, 0] },
        ]),
      )['3D/3dmodel.model'],
    );

    expect(XMLValidator.validate(xml)).toBe(true);

    const { model } = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '',
      isArray: (name) => repeated.has(name),
    }).parse(xml) as {
      model: {
        resources: {
          basematerials: { base: Array<{ name: string }> };
          object: ParsedObject[];
        };
        build: { item: Array<{ objectid: string; transform?: string }> };
      };
    };
    const objects = model.resources.object;
    const base = objects[3];

    expect(objects.map((object) => object.id)).toEqual(['2', '3', '4', '5']);
    expect(model.resources.basematerials.base).toHaveLength(2);
    expect(base.name).toBe('Base');
    expect(base.pid).toBeUndefined();
    expect(base.pindex).toBeUndefined();
    expect(base.mesh).toBeDefined();
    expect(
      objects[2].components?.component.map((item) => item.objectid),
    ).toEqual(['2', '3']);
    expect(model.build.item).toEqual([
      { objectid: '4' },
      { objectid: '5', transform: '1 0 0 0 1 0 0 0 1 20.5 0 0' },
    ]);
  });

  it('writes a separate object alone with no colors and no parent (base 3MF)', async () => {
    const { color: _color, ...baseMesh } = CubePart(wasm, 'Base', '#000000', 0);
    const xml = strFromU8(
      unzipSync(
        await EncodeThreeMf([], 'MyTrophy base', undefined, [
          { ...baseMesh, offset: [0, 0, 0] },
        ]),
      )['3D/3dmodel.model'],
    );

    expect(XMLValidator.validate(xml)).toBe(true);
    expect(xml).not.toContain('basematerials');
    expect(xml).not.toContain('components');

    const { model } = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '',
      isArray: (name) => repeated.has(name),
    }).parse(xml) as {
      model: {
        resources: { object: ParsedObject[] };
        build: { item: Array<{ objectid: string; transform?: string }> };
      };
    };

    expect(model.resources.object.map((object) => object.id)).toEqual(['2']);
    expect(model.resources.object[0].pid).toBeUndefined();
    expect(model.build.item).toEqual([
      { objectid: '2', transform: '1 0 0 0 1 0 0 0 1 0 0 0' },
    ]);
  });

  it('rejects a bad color and an empty part list', async () => {
    await expect(EncodeThreeMf([], 'x')).rejects.toThrow();
    await expect(
      EncodeThreeMf([CubePart(wasm, 'Terrain', 'red', 0)], 'x'),
    ).rejects.toThrow();
  });
});

describe('EncodeStlZip', () => {
  let wasm: ManifoldToplevel;

  beforeAll(async () => {
    wasm = await LoadManifold();
  });

  it('packs one STL per part', () => {
    const part = CubePart(wasm, 'Terrain', '#c9b38f', 0);
    const stl = EncodeBinaryStl(
      part.vertProperties,
      part.triVerts,
      part.numProp,
    );
    const entries = unzipSync(
      EncodeStlZip([
        { name: 'a-body.stl', stl },
        { name: 'a-route.stl', stl },
      ]),
    );

    expect(Object.keys(entries)).toEqual(['a-body.stl', 'a-route.stl']);
    expect(ParseBinaryStlIndexed(entries['a-route.stl']).triVerts.length).toBe(
      part.triVerts.length,
    );
    expect(() =>
      EncodeStlZip([
        { name: 'a.stl', stl },
        { name: 'a.stl', stl },
      ]),
    ).toThrow();
  });

  it('adds text files such as the attribution', () => {
    const part = CubePart(wasm, 'Terrain', '#c9b38f', 0);
    const stl = EncodeBinaryStl(
      part.vertProperties,
      part.triVerts,
      part.numProp,
    );
    const entries = unzipSync(
      EncodeStlZip([{ name: 'a-body.stl', stl }], {
        'ATTRIBUTION.txt': '© OpenStreetMap contributors\n',
      }),
    );

    expect(Object.keys(entries)).toEqual(['a-body.stl', 'ATTRIBUTION.txt']);
    expect(strFromU8(entries['ATTRIBUTION.txt'])).toBe(
      '© OpenStreetMap contributors\n',
    );
  });
});

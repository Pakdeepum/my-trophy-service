import { ManifoldService, type FileClientService } from '@app/common';
import { MemoryObjectStorage } from '@app/common/testing/memory-object-storage.js';
import type {
  Filament,
  ModelBundlePayload,
  ModelFile,
  ModelFileFormat,
  ModelFileRole,
  PlateSpec,
  ResolveFileKeyPayload,
} from '@app/contracts';
import { strFromU8, unzipSync } from 'fflate';
import {
  EncodeBinaryStl,
  ParseBinaryStlIndexed,
} from '../export/stl-writer.js';
import { EncodeStlZip } from '../export/stl-zip.js';
import { PlateFilesService } from '../plate/plate-files.service.js';
import { ModelBundleService } from './model-bundle.service.js';

const projectId = '6f1e2d3c-4b5a-4c6d-8e7f-001122334455';
const modelId = '0f8e2c4a-1b2c-4d3e-8f00-112233445566';
const modelFolder = `Model/Current/${projectId}/${modelId}/`;

/**
 * A stored file of the test model (its R2 key in the model folder).
 */
function StoredFile(role: ModelFileRole, format: ModelFileFormat): ModelFile {
  return {
    role,
    format,
    path: `${modelFolder}${role}.${format}`,
    fileId: '7e3c9a42-4444-4555-8666-c77788889999',
    bytes: 1,
  };
}

const storedFiles = [
  StoredFile('body', 'stl'),
  StoredFile('route', 'stl'),
  StoredFile('base', 'stl'),
  StoredFile('parts', 'zip'),
];

/**
 * Key resolution as file-service does it for the nameplate files.
 */
const fileClientService = {
  ResolveKey: (payload: ResolveFileKeyPayload) =>
    Promise.resolve({
      key: `Model/Current/${payload.vars.projectId}/plate/${payload.fileName}`,
      docsTypeCode: payload.docsTypeCode,
      folderCode: 'MODEL_CURRENT',
    }),
} as unknown as FileClientService;

/**
 * A catalog-like filament for the tests.
 */
function TestFilament(id: string, name: string, hex: string): Filament {
  return {
    id,
    brand: 'Bambu Lab',
    group: 'PLA Basic',
    material: 'pla',
    name,
    hex,
  };
}

const black = TestFilament('bambu-pla-basic-black', 'Black', '#000000');
const white = TestFilament(
  'bambu-pla-basic-jade-white',
  'Jade White',
  '#ffffff',
);

/**
 * Binary STL of an axis-aligned box.
 */
function BoxStl(size: [number, number, number], z = 0): Uint8Array {
  const [x, y, h] = size;
  const vertices = new Float32Array([
    0,
    0,
    z,
    x,
    0,
    z,
    x,
    y,
    z,
    0,
    y,
    z,
    0,
    0,
    z + h,
    x,
    0,
    z + h,
    x,
    y,
    z + h,
    0,
    y,
    z + h,
  ]);
  const triangles = new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2,
    3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
  ]);

  return EncodeBinaryStl(vertices, triangles, 3);
}

describe('ModelBundleService', () => {
  let objectStorage: MemoryObjectStorage;
  let service: ModelBundleService;

  const plate: PlateSpec = {
    shape: 'square',
    sizeMm: 100,
    lines: ['Hi 2026'],
    plate: black,
    plateText: white,
  };

  /**
   * A bundle payload for the stored test model.
   */
  const Payload = (
    overrides: Partial<ModelBundlePayload> = {},
  ): ModelBundlePayload => ({
    modelId,
    projectId,
    kind: 'zip',
    downloadStem: 'mytrophy-ATM-10.19กม.',
    parts: [
      { role: 'body', name: 'Terrain - Beige', color: '#c9b38f' },
      { role: 'route', name: 'Route - Red', color: '#d32f2f' },
    ],
    base: { pocketFloorMm: 6.4, heightMm: 10.4, filament: black },
    plate,
    files: storedFiles,
    ...overrides,
  });

  beforeEach(async () => {
    const manifold = new ManifoldService();

    await manifold.onModuleInit();
    objectStorage = new MemoryObjectStorage();
    service = new ModelBundleService(
      objectStorage.AsService(),
      new PlateFilesService(
        objectStorage.AsService(),
        fileClientService,
        manifold,
      ),
    );

    // A stored model in R2: two parts, the base and the STL ZIP
    const body = BoxStl([20, 20, 8]);
    const route = BoxStl([2, 20, 1], 8.1);
    const base = BoxStl([30, 30, 10.4]);

    await objectStorage.PutObject(`${modelFolder}body.stl`, body, 'model/stl');
    await objectStorage.PutObject(
      `${modelFolder}route.stl`,
      route,
      'model/stl',
    );
    await objectStorage.PutObject(`${modelFolder}base.stl`, base, 'model/stl');
    await objectStorage.PutObject(
      `${modelFolder}parts.zip`,
      EncodeStlZip(
        [
          { name: 'mytrophy-0f8e2c4a-body.stl', stl: body },
          { name: 'mytrophy-0f8e2c4a-route.stl', stl: route },
          { name: 'mytrophy-0f8e2c4a-base.stl', stl: base },
        ],
        { 'ATTRIBUTION.txt': 'Data\n' },
      ),
      'application/zip',
    );
  });

  it('names the ZIP entries after the project, adds the nameplate STLs and reuses the result', async () => {
    const first = await service.Bundle(Payload());
    const entries = unzipSync(await objectStorage.GetObject(first.path));

    expect(first.path).toMatch(
      new RegExp(`^${modelFolder}parts-[0-9a-f]{16}\\.zip$`),
    );
    expect(objectStorage.objects.get(first.path)?.contentType).toBe(
      'application/zip',
    );
    expect(Object.keys(entries)).toEqual([
      'mytrophy-ATM-10.19กม.-body.stl',
      'mytrophy-ATM-10.19กม.-route.stl',
      'mytrophy-ATM-10.19กม.-base.stl',
      'ATTRIBUTION.txt',
      'mytrophy-ATM-10.19กม.-plate.stl',
      'mytrophy-ATM-10.19กม.-plate-text.stl',
    ]);
    expect(strFromU8(entries['ATTRIBUTION.txt'])).toBe('Data\n');
    expect(entries['mytrophy-ATM-10.19กม.-body.stl']).toEqual(
      BoxStl([20, 20, 8]),
    );

    // The plate sits on the rim (z 0 to 1.6), the letters above it
    const board = ParseBinaryStlIndexed(
      entries['mytrophy-ATM-10.19กม.-plate.stl'],
    );
    const letters = ParseBinaryStlIndexed(
      entries['mytrophy-ATM-10.19กม.-plate-text.stl'],
    );
    const boardZ = board.vertProperties.filter((_, index) => index % 3 === 2);
    const lettersZ = letters.vertProperties.filter(
      (_, index) => index % 3 === 2,
    );

    expect(Math.max(...boardZ)).toBeCloseTo(1.6, 3);
    expect(Math.min(...lettersZ)).toBeGreaterThan(1.6);

    // Same text and colors: the same file
    await expect(service.Bundle(Payload())).resolves.toEqual(first);

    // New text: a new file, the older one and the older plate are removed
    const second = await service.Bundle(
      Payload({ plate: { ...plate, lines: ['Other'] } }),
    );
    const modelKeys = (await objectStorage.ListAllObjects(modelFolder)).map(
      (object) => object.key,
    );
    const plateFiles = await objectStorage.ListAllObjects(
      `Model/Current/${projectId}/plate/`,
    );

    expect(second.path).not.toBe(first.path);
    expect(modelKeys.filter((key) => key.includes('/parts-'))).toEqual([
      second.path,
    ]);
    expect(plateFiles).toHaveLength(4);
    expect(
      plateFiles.every((file) => /\/[0-9a-f]{16}-plate/.test(file.key)),
    ).toBe(true);
    expect(
      objectStorage.objects.get(
        plateFiles.find((file) => file.key.endsWith('.3mf'))?.key ?? '',
      )?.contentType,
    ).toBe('model/3mf');

    // Without a nameplate: the stored entries, renamed
    const plain = await service.Bundle(Payload({ plate: null }));

    expect(
      Object.keys(unzipSync(await objectStorage.GetObject(plain.path))),
    ).toEqual([
      'mytrophy-ATM-10.19กม.-body.stl',
      'mytrophy-ATM-10.19กม.-route.stl',
      'mytrophy-ATM-10.19กม.-base.stl',
      'ATTRIBUTION.txt',
    ]);
  });

  it('builds the files of a model in history next to its files there', async () => {
    const historyFolder = `Model/History/${projectId}/${modelId}/`;

    for (const file of storedFiles) {
      const stored = await objectStorage.GetObject(file.path);

      await objectStorage.PutObject(
        file.path.replace(modelFolder, historyFolder),
        stored,
        'model/stl',
      );
    }

    const built = await service.Bundle(
      Payload({
        plate: null,
        files: storedFiles.map((file) => ({
          ...file,
          path: file.path.replace(modelFolder, historyFolder),
        })),
      }),
    );

    expect(built.path.startsWith(`${historyFolder}parts-`)).toBe(true);
  });

  it('builds the assembled GLB with the nameplate on the rim', async () => {
    const built = await service.Bundle(Payload({ kind: 'glb' }));
    const glb = await objectStorage.GetObject(built.path);
    const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
    const json = JSON.parse(
      new TextDecoder().decode(glb.subarray(20, 20 + view.getUint32(12, true))),
    ) as {
      nodes: Array<{ name: string }>;
      accessors: Array<{ min?: number[]; max?: number[] }>;
      meshes: Array<{
        primitives: Array<{ attributes: { POSITION: number } }>;
      }>;
    };
    const PositionBox = (mesh: number): { min: number[]; max: number[] } => {
      const accessor =
        json.accessors[json.meshes[mesh].primitives[0].attributes.POSITION];

      return { min: accessor.min ?? [], max: accessor.max ?? [] };
    };

    expect(built.path).toMatch(
      new RegExp(`^${modelFolder}scene-[0-9a-f]{16}\\.glb$`),
    );
    expect(json.nodes.map((node) => node.name)).toEqual([
      'Base - Bambu Lab PLA Basic Black',
      'Terrain - Beige',
      'Route - Red',
      'Plate - Bambu Lab PLA Basic Black',
      'Plate text - Bambu Lab PLA Basic Jade White',
    ]);

    // glTF y is the model z in meters: base 0, body on the 6.4 mm floor, plate on the 10.4 mm rim
    expect(PositionBox(0).min[1]).toBeCloseTo(0, 6);
    expect(PositionBox(1).min[1]).toBeCloseTo(0.0064, 6);
    expect(PositionBox(3).min[1]).toBeCloseTo(0.0104, 6);
    expect(PositionBox(3).max[1]).toBeCloseTo(0.012, 6);
  });

  it('builds a GLB without a nameplate and rejects bad payloads', async () => {
    const built = await service.Bundle(Payload({ kind: 'glb', plate: null }));

    expect(built.bytes).toBeGreaterThan(0);
    expect(() =>
      service.Bundle(Payload({ kind: 'glb', base: null })),
    ).toThrow();
    expect(() => service.Bundle(Payload({ kind: 'glb', parts: [] }))).toThrow();

    for (const downloadStem of [
      'ATM',
      'mytrophy-',
      'mytrophy-a b',
      'mytrophy-a/b',
    ]) {
      expect(() => service.Bundle(Payload({ downloadStem }))).toThrow();
    }

    expect(() =>
      service.Bundle(
        Payload({
          parts: [{ role: 'base' as 'body', name: 'x', color: '#000000' }],
        }),
      ),
    ).toThrow();

    // Files of another model, files in two folders, no files
    const otherModel = '1a2b3c4d-1b2c-4d3e-8f00-112233445566';

    for (const files of [
      storedFiles.map((file) => ({
        ...file,
        path: file.path.replace(modelId, otherModel),
      })),
      [
        storedFiles[0],
        {
          ...storedFiles[3],
          path: `Model/History/${projectId}/${modelId}/parts.zip`,
        },
      ],
      [],
    ]) {
      expect(() => service.Bundle(Payload({ files }))).toThrow();
    }
  });

  it('rejects text that does not fit and reports a missing model file', async () => {
    await expect(
      service.Bundle(Payload({ plate: { ...plate, lines: ['x'.repeat(26)] } })),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PLATE_TEXT' } });

    await objectStorage.DeleteObject(`${modelFolder}parts.zip`);
    await expect(service.Bundle(Payload())).rejects.toMatchObject({
      error: { code: 'NOT_FOUND' },
    });
  });
});

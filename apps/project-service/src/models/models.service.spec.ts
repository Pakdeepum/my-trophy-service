import type {
  ModelRecord,
  ProjectRecord,
  SaveModelPayload,
} from '@app/contracts';
import type { Repository } from '../persistence/repository.js';
import { ModelsService } from './models.service.js';

const projectId = '0b6e3b4a-1111-4222-8333-944455556666';
const modelId = '5c1a7f20-2222-4333-8444-a55566667777';

/**
 * Minimal in-memory repository.
 */
class MemoryRepository<T extends { id: string }> implements Repository<T> {
  rows: T[] = [];

  /**
   * Find one row by id.
   */
  FindById(id: string): Promise<T | null> {
    return Promise.resolve(this.rows.find((row) => row.id === id) ?? null);
  }

  /**
   * Rows matching a shallow filter.
   */
  FindAll(filter?: Partial<T>): Promise<T[]> {
    const entries = Object.entries(filter ?? {});

    return Promise.resolve(
      this.rows.filter((row) =>
        entries.every(
          ([key, value]) => (row as Record<string, unknown>)[key] === value,
        ),
      ),
    );
  }

  /**
   * Add a row.
   */
  Create(entity: T): Promise<T> {
    this.rows.push(entity);

    return Promise.resolve(entity);
  }

  /**
   * Not used.
   */
  Update(): Promise<T | null> {
    return Promise.resolve(null);
  }

  /**
   * Not used.
   */
  Delete(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

/**
 * Valid save payload.
 */
function SavePayload(
  overrides: Partial<SaveModelPayload> = {},
): SaveModelPayload {
  return {
    id: modelId,
    projectId,
    configHash: 'abc',
    files: [
      {
        role: 'body',
        format: 'stl',
        path: `models/${modelId}/body.stl`,
        bytes: 10,
      },
      {
        role: 'route',
        format: 'stl',
        path: `models/${modelId}/route.stl`,
        bytes: 10,
      },
      {
        role: 'model',
        format: '3mf',
        path: `models/${modelId}/model.3mf`,
        bytes: 10,
      },
      {
        role: 'parts',
        format: 'zip',
        path: `models/${modelId}/parts.zip`,
        bytes: 10,
      },
    ],
    parts: [
      { role: 'body', color: '#c9b38f', triangleCount: 90, volumeMm3: 1000 },
      { role: 'route', color: '#D32F2F', triangleCount: 10, volumeMm3: 5 },
    ],
    triangleCount: 100,
    stats: {
      shape: 'square',
      sizeMm: 100,
      widthMm: 100,
      depthMm: 100,
      cellMm: 0.4,
      exaggeration: 2,
      reliefMm: 20,
      heightMm: 25.5,
      minElevationM: 200,
      maxElevationM: 300,
      elapsedMs: 1000,
    },
    ...overrides,
  };
}

describe('ModelsService', () => {
  let models: MemoryRepository<ModelRecord>;
  let service: ModelsService;

  beforeEach(() => {
    const projects = new MemoryRepository<ProjectRecord>();

    projects.rows.push({ id: projectId } as ProjectRecord);
    models = new MemoryRepository<ModelRecord>();
    service = new ModelsService(models, projects);
  });

  it('saves a ready model and lists it', async () => {
    const saved = await service.Save(SavePayload());
    const list = await service.FindByProject({ projectId });

    expect(saved.status).toBe('ready');
    expect(saved.parts?.map((part) => part.role)).toEqual(['body', 'route']);
    expect(list.map((model) => model.id)).toEqual([modelId]);
    await expect(service.FindById({ id: modelId })).resolves.toMatchObject({
      id: modelId,
    });
  });

  it('saves a buildings part with its STL and count', async () => {
    const base = SavePayload();
    const saved = await service.Save(
      SavePayload({
        files: [
          ...base.files,
          {
            role: 'buildings',
            format: 'stl',
            path: `models/${modelId}/buildings.stl`,
            bytes: 10,
          },
        ],
        parts: [
          ...base.parts,
          { role: 'buildings', color: '#e0e0e0', triangleCount: 40, volumeMm3: 50 },
        ],
        stats: { ...base.stats, buildingCount: 3 },
      }),
    );

    expect(saved.parts?.map((part) => part.role)).toEqual([
      'body',
      'route',
      'buildings',
    ]);
    expect(saved.stats.buildingCount).toBe(3);
  });

  it('saves the members of a merged part', async () => {
    const base = SavePayload();
    const saved = await service.Save(
      SavePayload({
        parts: [{ ...base.parts[0], members: ['body', 'route'] }],
      }),
    );

    expect(saved.parts?.[0].members).toEqual(['body', 'route']);
  });

  it('saves the part names and the nameplate-era files (N5)', async () => {
    const valid = SavePayload();
    const name = 'Terrain + Route - Bambu Lab PLA Basic Beige (10201)';
    const extraFiles = [
      { role: 'piece' as const, format: 'stl' as const },
      { role: 'base' as const, format: '3mf' as const },
    ].map((file) => ({
      ...file,
      path: `models/${modelId}/${file.role}.${file.format}`,
      bytes: 10,
    }));
    const saved = await service.Save(
      SavePayload({
        files: [...valid.files, ...extraFiles],
        parts: [{ ...valid.parts[0], name }],
      }),
    );

    expect(saved.parts?.[0].name).toBe(name);
    expect(saved.files.map((file) => `${file.role}.${file.format}`)).toEqual(
      expect.arrayContaining(['piece.stl', 'base.3mf']),
    );

    for (const badName of ['', 'x'.repeat(301), 5]) {
      await expect(
        service.Save(
          SavePayload({
            parts: [{ ...valid.parts[0], name: badName as string }],
          }),
        ),
      ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
    }
  });

  it('saves the base with its STL (P6) and rejects a half-sent base', async () => {
    const valid = SavePayload();
    const baseFile = {
      role: 'base' as const,
      format: 'stl' as const,
      path: `models/${modelId}/base.stl`,
      bytes: 10,
    };
    const base = {
      widthMm: 112.6,
      depthMm: 112.6,
      heightMm: 10.4,
      pocketFloorMm: 6.4,
      triangleCount: 5000,
      volumeMm3: 60000,
    };
    const saved = await service.Save(
      SavePayload({ files: [...valid.files, baseFile], base }),
    );

    expect(saved.base).toEqual(base);

    for (const overrides of [
      { base },
      { files: [...valid.files, baseFile] },
      { files: [...valid.files, baseFile], base: { ...base, heightMm: 0 } },
      {
        parts: [
          ...valid.parts,
          { role: 'base', color: '#000000', triangleCount: 1, volumeMm3: 1 },
        ],
        files: [...valid.files, baseFile],
        base,
      },
    ] as Array<Partial<SaveModelPayload>>) {
      await expect(service.Save(SavePayload(overrides))).rejects.toMatchObject({
        error: { code: 'INVALID_PAYLOAD' },
      });
    }
  });

  it('rejects a file path outside the model folder', async () => {
    await expect(
      service.Save(
        SavePayload({
          files: [
            { role: 'body', format: 'stl', path: '../etc/body.stl', bytes: 1 },
          ],
        }),
      ),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
  });

  it('rejects bad role/format pairs, duplicates and bad parts', async () => {
    const valid = SavePayload();
    const invalid: Array<Partial<SaveModelPayload>> = [
      {
        files: [
          ...valid.files,
          {
            role: 'route',
            format: '3mf',
            path: `models/${modelId}/route.3mf`,
            bytes: 1,
          },
        ],
      },
      { files: [...valid.files, valid.files[0]] },
      { parts: [] },
      { parts: [valid.parts[0], valid.parts[0]] },
      { parts: [{ ...valid.parts[0], color: 'red' }] },
      { parts: [{ ...valid.parts[0], role: 'water' }] },
      { parts: [{ ...valid.parts[0], members: ['route', 'body'] }] },
      { parts: [{ ...valid.parts[0], members: ['body', 'body'] }] },
      {
        parts: [
          { ...valid.parts[0], members: ['body', 'lake' as 'water'] },
        ],
      },
    ];

    for (const overrides of invalid) {
      await expect(service.Save(SavePayload(overrides))).rejects.toMatchObject({
        error: { code: 'INVALID_PAYLOAD' },
      });
    }
  });

  it('returns NOT_FOUND for an unknown project or model', async () => {
    await expect(
      service.Save(
        SavePayload({ projectId: '9b6e3b4a-1111-4222-8333-944455556666' }),
      ),
    ).rejects.toMatchObject({ error: { code: 'NOT_FOUND' } });
    await expect(service.FindById({ id: 'missing' })).rejects.toMatchObject({
      error: { code: 'NOT_FOUND' },
    });
  });
});

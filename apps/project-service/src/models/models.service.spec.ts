import type { FileClientService } from '@app/common';
import type {
  ModelFile,
  ModelFileFormat,
  ModelFileRole,
  ModelRecord,
  MoveModelToHistoryPayload,
  SaveModelPayload,
} from '@app/contracts';
import type {
  HistoryModel,
  ModelRepository,
} from '../persistence/model-repository.js';
import type { ProjectRepository } from '../persistence/project-repository.js';
import { ModelsService } from './models.service.js';

const projectId = '0b6e3b4a-1111-4222-8333-944455556666';
const modelId = '5c1a7f20-2222-4333-8444-a55566667777';
const olderModelId = '6d2b8f31-3333-4444-8555-b66677778888';

/**
 * A stored file of a model in `Model/Current/`, registered.
 */
function File(
  role: ModelFileRole,
  format: ModelFileFormat,
  id: string = modelId,
): ModelFile {
  return {
    role,
    format,
    path: `Model/Current/${projectId}/${id}/${role}.${format}`,
    fileId: '7e3c9a42-4444-4555-8666-c77788889999',
    bytes: 10,
  };
}

/**
 * In-memory model repository.
 */
class MemoryModelRepository implements ModelRepository {
  rows: ModelRecord[] = [];

  /**
   * The models of a project, newest first.
   */
  FindByProject(id: string): Promise<ModelRecord[]> {
    return Promise.resolve(
      this.rows
        .filter((row) => row.projectId === id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    );
  }

  /**
   * One model, or null.
   */
  FindById(id: string): Promise<ModelRecord | null> {
    return Promise.resolve(this.rows.find((row) => row.id === id) ?? null);
  }

  /**
   * Add a model.
   */
  Create(record: ModelRecord): Promise<void> {
    this.rows.push(record);

    return Promise.resolve();
  }

  /**
   * Other models with a file still in `Model/Current/`.
   */
  FindIdsInCurrent(id: string, exceptModelId: string): Promise<string[]> {
    return Promise.resolve(
      this.rows
        .filter(
          (row) =>
            row.projectId === id &&
            row.id !== exceptModelId &&
            row.files.some((file) => file.path.startsWith('Model/Current/')),
        )
        .map((row) => row.id),
    );
  }

  /**
   * Not used by these tests (the cleanup job has its own spec).
   */
  FindHistoryOlderThan(): Promise<HistoryModel[]> {
    return Promise.resolve([]);
  }

  /**
   * Mark a model expired without files.
   */
  Expire(id: string): Promise<void> {
    const row = this.rows.find((item) => item.id === id);

    if (row) {
      row.status = 'expired';
      row.files = [];
    }

    return Promise.resolve();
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
      File('body', 'stl'),
      File('route', 'stl'),
      File('model', '3mf'),
      File('parts', 'zip'),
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
  let models: MemoryModelRepository;
  let moves: MoveModelToHistoryPayload[];
  let failMoves: boolean;
  let service: ModelsService;

  beforeEach(() => {
    // Only the existence check is used
    const projects = {
      Exists: (id: string) => Promise.resolve(id === projectId),
    } as unknown as ProjectRepository;

    // The move swaps the keys of the moved model to History, like file-service
    const fileClientService = {
      MoveModelToHistory: (payload: MoveModelToHistoryPayload) => {
        if (failMoves) {
          return Promise.reject(new Error('R2 down'));
        }

        moves.push(payload);

        const moved = models.rows.find((row) => row.id === payload.modelId);

        for (const file of moved?.files ?? []) {
          file.path = file.path.replace('Model/Current/', 'Model/History/');
        }

        return Promise.resolve({
          fromPrefix: '',
          toPrefix: '',
          objectCount: moved?.files.length ?? 0,
          fileCount: moved?.files.length ?? 0,
        });
      },
    } as unknown as FileClientService;

    models = new MemoryModelRepository();
    moves = [];
    failMoves = false;
    service = new ModelsService(models, projects, fileClientService);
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

  it('moves the older models to history after a save, and again after a failed move', async () => {
    models.rows.push({
      ...SavePayload({
        id: olderModelId,
        files: [File('body', 'stl', olderModelId)],
      }),
      status: 'ready',
      createdAt: '2026-11-30T00:00:00.000Z',
    });
    failMoves = true;
    await service.Save(SavePayload());

    // Let the background move of the save run (it fails)
    await new Promise((resolve) => setImmediate(resolve));

    // The failed move left the files in Current
    expect(moves).toEqual([]);
    expect(models.rows[0].files[0].path).toMatch(/^Model\/Current\//);

    failMoves = false;
    await service.MoveOlderToHistory(projectId, modelId);

    expect(moves).toEqual([{ projectId, modelId: olderModelId }]);
    expect(models.rows[0].files[0].path).toBe(
      `Model/History/${projectId}/${olderModelId}/body.stl`,
    );
    expect(models.rows[1].files[0].path).toMatch(/^Model\/Current\//);

    // Nothing left to move
    await service.MoveOlderToHistory(projectId, modelId);
    expect(moves).toHaveLength(1);
  });

  it('saves a buildings part with its STL and count', async () => {
    const base = SavePayload();
    const saved = await service.Save(
      SavePayload({
        files: [...base.files, File('buildings', 'stl')],
        parts: [
          ...base.parts,
          {
            role: 'buildings',
            color: '#e0e0e0',
            triangleCount: 40,
            volumeMm3: 50,
          },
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
    const saved = await service.Save(
      SavePayload({
        files: [...valid.files, File('piece', 'stl'), File('base', '3mf')],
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
    const baseFile = File('base', 'stl');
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

  it('rejects a key outside the model folder or without a file id', async () => {
    const body = File('body', 'stl');

    for (const file of [
      { ...body, path: '../etc/body.stl' },
      { ...body, path: `models/${modelId}/body.stl` },
      { ...body, path: `Model/History/${projectId}/${modelId}/body.stl` },
      { ...body, path: `Model/Current/${projectId}/${olderModelId}/body.stl` },
      { ...body, path: `Model/Current/${projectId}/${modelId}/route.stl` },
      { ...body, fileId: 'x' },
    ]) {
      await expect(
        service.Save(SavePayload({ files: [file] })),
      ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
    }
  });

  it('rejects bad role/format pairs, duplicates and bad parts', async () => {
    const valid = SavePayload();
    const invalid: Array<Partial<SaveModelPayload>> = [
      { files: [...valid.files, File('route', '3mf')] },
      { files: [...valid.files, valid.files[0]] },
      { parts: [] },
      { parts: [valid.parts[0], valid.parts[0]] },
      { parts: [{ ...valid.parts[0], color: 'red' }] },
      { parts: [{ ...valid.parts[0], role: 'water' }] },
      { parts: [{ ...valid.parts[0], members: ['route', 'body'] }] },
      { parts: [{ ...valid.parts[0], members: ['body', 'body'] }] },
      {
        parts: [{ ...valid.parts[0], members: ['body', 'lake' as 'water'] }],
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
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
    await expect(service.FindById({ id: 'missing' })).rejects.toMatchObject({
      error: { code: 'NOT_FOUND' },
    });
    await expect(
      service.FindByProject({
        projectId: '9b6e3b4a-1111-4222-8333-944455556666',
      }),
    ).rejects.toMatchObject({ error: { code: 'NOT_FOUND' } });
  });
});

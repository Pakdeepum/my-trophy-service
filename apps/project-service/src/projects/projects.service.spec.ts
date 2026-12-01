import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { RpcException } from '@nestjs/microservices';
import type { FileClientService } from '@app/common';
import { MemoryObjectStorage } from '@app/common/testing/memory-object-storage.js';
import type {
  GpxFileRecord,
  LandmarkModelRecord,
  ProjectRecord,
  ProjectView,
  ResolveFileKeyPayload,
} from '@app/contracts';
import { ParseFilaments } from '../filaments/filament-catalog.js';
import type { FilamentsService } from '../filaments/filaments.service.js';
import type {
  GpxUpload,
  ProjectRepository,
  StoredProject,
} from '../persistence/project-repository.js';
import type { Repository } from '../persistence/repository.js';
import { DefaultSlotFilaments } from './project-defaults.js';
import { ProjectsService } from './projects.service.js';

const sampleGpx = readFileSync(
  path.join(process.cwd(), 'test', 'fixtures', 'sample.gpx'),
);
const seedFilaments = ParseFilaments(
  JSON.parse(
    readFileSync(path.join(process.cwd(), 'seed', 'filaments.json'), 'utf8'),
  ),
).filaments;
const filamentsService = {
  Catalog: () =>
    Promise.resolve(
      new Map(seedFilaments.map((filament) => [filament.id, filament])),
    ),
} as unknown as FilamentsService;

/**
 * Key resolution as file-service does it for the route file.
 */
const fileClientService = {
  ResolveKey: (payload: ResolveFileKeyPayload) =>
    Promise.resolve({
      key: `Model/Current/${payload.vars.projectId}/${payload.fileName}`,
      docsTypeCode: payload.docsTypeCode,
      folderCode: 'MODEL_CURRENT',
    }),
} as unknown as FileClientService;

/**
 * In-memory project repository for tests (one lock-free update at a time).
 */
class MemoryProjectRepository implements ProjectRepository {
  projects: ProjectRecord[] = [];
  gpxFiles: GpxFileRecord[] = [];
  uploads: GpxUpload[] = [];
  failCreate = false;

  /**
   * Every project with its GPX upload.
   */
  FindAll(): Promise<StoredProject[]> {
    return Promise.resolve(
      this.projects.flatMap((project) => this.Stored(project) ?? []),
    );
  }

  /**
   * One project, or null.
   */
  FindById(id: string): Promise<StoredProject | null> {
    const project = this.projects.find((row) => row.id === id);

    return Promise.resolve(project ? this.Stored(project) : null);
  }

  /**
   * True when the project exists.
   */
  Exists(id: string): Promise<boolean> {
    return Promise.resolve(this.projects.some((row) => row.id === id));
  }

  /**
   * The GPX upload of a project with its points.
   */
  FindGpxFile(projectId: string): Promise<GpxFileRecord | null> {
    return Promise.resolve(
      this.gpxFiles.find((row) => row.projectId === projectId) ?? null,
    );
  }

  /**
   * A registered GPX file.
   */
  FindGpxUpload(fileId: string): Promise<GpxUpload | null> {
    return Promise.resolve(
      this.uploads.find((upload) => upload.fileId === fileId) ?? null,
    );
  }

  /**
   * Store both rows, or fail when `failCreate` is set.
   */
  Create(project: ProjectRecord, gpxFile: GpxFileRecord): Promise<void> {
    if (this.failCreate) {
      return Promise.reject(new Error('connection lost'));
    }

    this.projects.push(project);
    this.gpxFiles.push(gpxFile);

    return Promise.resolve();
  }

  /**
   * Apply a change and store the result.
   */
  async UpdateLocked(
    id: string,
    Change: (stored: StoredProject) => ProjectRecord,
  ): Promise<StoredProject | null> {
    const stored = await this.FindById(id);

    if (!stored) {
      return null;
    }

    const changed = Change(stored);
    const index = this.projects.findIndex((row) => row.id === id);

    this.projects[index] = changed;

    return { project: changed, gpxFile: stored.gpxFile };
  }

  /**
   * A project with its GPX summary, or null without one.
   */
  private Stored(project: ProjectRecord): StoredProject | null {
    const gpxFile = this.gpxFiles.find((row) => row.projectId === project.id);

    if (!gpxFile) {
      return null;
    }

    const { routePath: _routePath, ...summary } = gpxFile;

    return { project, gpxFile: summary };
  }
}

/**
 * In-memory landmark model list (only `FindAll` is used).
 */
class MemoryLandmarkModels {
  rows: LandmarkModelRecord[] = [];

  /**
   * Every model.
   */
  FindAll(): Promise<LandmarkModelRecord[]> {
    return Promise.resolve([...this.rows]);
  }
}

describe('ProjectsService', () => {
  let repository: MemoryProjectRepository;
  let landmarkModels: MemoryLandmarkModels;
  let storage: MemoryObjectStorage;
  let service: ProjectsService;

  /**
   * A service on the shared test doubles.
   */
  const NewService = (): ProjectsService =>
    new ProjectsService(
      repository,
      storage.AsService(),
      fileClientService,
      filamentsService,
      landmarkModels as unknown as Repository<LandmarkModelRecord>,
    );

  /**
   * Upload a GPX file to the test store and register it, as the gateway
   * does. Returns the ids to send.
   */
  const Upload = async (
    content: Buffer = sampleGpx,
    projectId: string = randomUUID(),
  ): Promise<{ projectId: string; fileId: string; key: string }> => {
    const fileId = randomUUID();
    const key = `Model/Current/${projectId}/${randomUUID()}.gpx`;

    await storage.PutObject(key, content, 'application/gpx+xml');
    repository.uploads.push({
      fileId,
      objectKey: key,
      originalName: 'moat.gpx',
      bytes: content.length,
    });

    return { projectId, fileId, key };
  };

  /**
   * Create a project from the sample GPX file.
   */
  const Create = async (name?: string): Promise<ProjectView> => {
    const { projectId, fileId } = await Upload();

    return service.CreateFromGpx({ projectId, fileId, name });
  };

  beforeEach(() => {
    repository = new MemoryProjectRepository();
    landmarkModels = new MemoryLandmarkModels();
    storage = new MemoryObjectStorage();
    service = NewService();
  });

  it('creates a GPX record and a project with defaults', async () => {
    const { projectId, fileId, key } = await Upload();
    const view = await service.CreateFromGpx({ projectId, fileId });

    expect(repository.projects).toHaveLength(1);
    expect(repository.gpxFiles).toHaveLength(1);
    expect(view.id).toBe(projectId);
    expect(view.name).toBe('Chiang Mai moat loop');
    expect(view.gpxFileId).toBe(repository.gpxFiles[0].id);
    expect(repository.gpxFiles[0]).toMatchObject({
      projectId,
      fileId,
      objectKey: key,
      originalName: 'moat.gpx',
      bytes: sampleGpx.length,
    });
    expect(view.frame).toEqual({ shape: 'square', sizeMm: 100 });
    expect(view.routeSummary.pointCount).toBe(27);
    expect(view.routeSummary.originalName).toBe('moat.gpx');
  });

  it('prefers the user name', async () => {
    const view = await Create('  My run  ');

    expect(view.name).toBe('My run');
  });

  it('maps an invalid GPX to INVALID_GPX and writes nothing', async () => {
    const { projectId, fileId } = await Upload(Buffer.from('<kml></kml>'));
    const result = service.CreateFromGpx({ projectId, fileId });

    await expect(result).rejects.toBeInstanceOf(RpcException);
    await expect(result).rejects.toMatchObject({
      error: { code: 'INVALID_GPX', details: { reason: 'NOT_GPX' } },
    });
    expect(repository.projects).toHaveLength(0);
    expect(repository.gpxFiles).toHaveLength(0);
  });

  it('accepts only a registered GPX upload of the same project', async () => {
    const other = await Upload();

    // Bad ids, an unknown file, a file of another project
    for (const payload of [
      { projectId: 'x', fileId: other.fileId },
      { projectId: randomUUID(), fileId: randomUUID() },
      { projectId: randomUUID(), fileId: other.fileId },
    ]) {
      await expect(service.CreateFromGpx(payload)).rejects.toMatchObject({
        error: { code: 'INVALID_PAYLOAD' },
      });
    }

    expect(repository.projects).toHaveLength(0);
  });

  it('reports a GPX file missing from R2 and an R2 failure', async () => {
    const missing = await Upload();

    await storage.DeleteObject(missing.key);
    await expect(
      service.CreateFromGpx({
        projectId: missing.projectId,
        fileId: missing.fileId,
      }),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });

    const failing = await Upload();

    storage.GetObjectOrNull = () => Promise.reject(new Error('timeout'));
    await expect(
      service.CreateFromGpx({
        projectId: failing.projectId,
        fileId: failing.fileId,
      }),
    ).rejects.toMatchObject({ error: { code: 'STORAGE_UNAVAILABLE' } });
  });

  it('passes a failed project write on', async () => {
    repository.failCreate = true;

    await expect(Create()).rejects.toThrow('connection lost');
    expect(repository.gpxFiles).toHaveLength(0);
  });

  it('throws NOT_FOUND for an unknown project', async () => {
    await expect(service.FindById({ id: 'missing' })).rejects.toMatchObject({
      error: { code: 'NOT_FOUND' },
    });
  });

  it('returns the route as a GeoJSON Feature', async () => {
    const view = await Create();
    const route = await service.GetRoute({ id: view.id });

    expect(route.type).toBe('Feature');
    expect(route.geometry.type).toBe('LineString');
    expect(route.geometry.coordinates.length).toBeGreaterThan(1);
    expect(route.bbox).toEqual([98.9805, 18.7835, 98.9945, 18.7955]);
    expect(route.properties.projectId).toBe(view.id);
    await expect(service.GetRoute({ id: 'missing' })).rejects.toMatchObject({
      error: { code: 'NOT_FOUND' },
    });
  });

  it('updates settings, refits the area and returns the frame outline', async () => {
    const view = await Create();
    const updated = await service.Update({
      id: view.id,
      changes: { frame: { shape: 'hexagon' }, area: { paddingPct: 20 } },
    });

    expect(view.frameOutline.geometry.coordinates[0]).toHaveLength(5);
    expect(updated.frame.shape).toBe('hexagon');
    expect(updated.area.paddingPct).toBe(20);
    expect(updated.area.sizeMeters).toBeGreaterThan(view.area.sizeMeters);
    expect(updated.frameOutline.geometry.coordinates[0]).toHaveLength(7);
    expect(repository.projects[0].frame.shape).toBe('hexagon');
  });

  it('saves a route width change', async () => {
    const view = await Create();
    const updated = await service.Update({
      id: view.id,
      changes: { route: { widthMm: 0.5 } },
    });

    expect(updated.route).toEqual({ widthMm: 0.5 });
    expect(repository.projects[0].route).toEqual({ widthMm: 0.5 });
  });

  it('fills buildings defaults for old rows and saves the toggle', async () => {
    const view = await Create();
    const { buildings: _buildings, ...oldRow } = repository.projects[0];

    repository.projects[0] = {
      ...oldRow,
      colors: {
        baseColor: '#3a3a3a',
        routeColor: '#d32f2f',
        terrainColors: { terrain: '#c9b38f' },
      },
    } as never;

    const loaded = await service.FindById({ id: view.id });
    const [listed] = await service.FindAll();
    const updated = await service.Update({
      id: view.id,
      changes: { buildings: { enabled: false } },
    });

    // Old rows read as city blocks
    expect(loaded.buildings).toEqual({ enabled: true, mode: 'cityBlocks' });
    expect(loaded.colors.filaments).toEqual(DefaultSlotFilaments('pla'));
    expect(loaded.colors.maxColors).toBe(4);
    expect(loaded.palette.buildings.id).toBe('bambu-pla-basic-light-gray');
    expect(listed.buildings).toEqual({ enabled: true, mode: 'cityBlocks' });
    expect(updated.buildings).toEqual({ enabled: false, mode: 'cityBlocks' });
    expect(repository.projects[0].buildings).toEqual({
      enabled: false,
      mode: 'cityBlocks',
    });
    expect(repository.projects[0].print).toEqual({ nozzleMm: 0.4 });
    expect(repository.projects[0].colors.filaments).toEqual(
      DefaultSlotFilaments('pla'),
    );
  });

  it('stores a nozzle change', async () => {
    const view = await Create();
    const updated = await service.Update({
      id: view.id,
      changes: { print: { nozzleMm: 0.2 } },
    });

    expect(view.print).toEqual({ nozzleMm: 0.4 });
    expect(updated.print).toEqual({ nozzleMm: 0.2 });
    expect(repository.projects[0].print).toEqual({ nozzleMm: 0.2 });
  });

  it('starts new projects with buildings off and returns the palette and config hash', async () => {
    const view = await Create();

    expect(view.buildings).toEqual({ enabled: false, mode: 'landmarks' });
    expect(repository.projects[0].buildings).toEqual({
      enabled: false,
      mode: 'landmarks',
    });
    expect(view.palette.water.hex).toBe('#0056b8');
    expect(view.configHash).toHaveLength(16);
  });

  it('changes the config hash with a printed filament, not with the base', async () => {
    const view = await Create();
    const base = await service.Update({
      id: view.id,
      changes: { colors: { filaments: { base: 'bambu-pla-basic-dark-gray' } } },
    });
    const route = await service.Update({
      id: view.id,
      changes: { colors: { filaments: { route: 'bambu-pla-basic-orange' } } },
    });

    expect(base.configHash).toBe(view.configHash);
    expect(route.configHash).not.toBe(view.configHash);
  });

  it('starts with no nameplate text and returns the line limits of the size', async () => {
    const view = await Create();

    // Square 100 mm: one line of 25 characters
    expect(view.plate).toEqual({ lines: [] });
    expect(view.plateLimits).toEqual([25]);
    expect(view.plateFits).toBe(true);
    expect(view.palette.plate.name).toBe('Black');
    expect(view.palette.plateText.name).toBe('Jade White');
  });

  it('saves nameplate text and colors without changing the config hash', async () => {
    const view = await Create();
    const updated = await service.Update({
      id: view.id,
      changes: {
        plate: { lines: ['Amazing thailand marathon', ''] },
        colors: { filaments: { plate: 'bambu-pla-basic-orange' } },
      },
    });

    expect(updated.plate).toEqual({ lines: ['Amazing thailand marathon'] });
    expect(repository.projects[0].plate).toEqual({
      lines: ['Amazing thailand marathon'],
    });
    expect(updated.palette.plate.name).toBe('Orange');
    expect(updated.configHash).toBe(view.configHash);
  });

  it('rejects nameplate text that does not fit with INVALID_PLATE_TEXT', async () => {
    const view = await Create();

    await expect(
      service.Update({
        id: view.id,
        changes: { plate: { lines: ['x'.repeat(26)] } },
      }),
    ).rejects.toMatchObject({
      error: {
        code: 'INVALID_PLATE_TEXT',
        details: { reason: 'tooLong', line: 1, length: 26, limit: 25 },
      },
    });
    await expect(
      service.Update({
        id: view.id,
        changes: { plate: { lines: ['a', 'b'] } },
      }),
    ).rejects.toMatchObject({
      error: { details: { reason: 'tooManyLines', lines: 2, limit: 1 } },
    });
    await expect(
      service.Update({
        id: view.id,
        changes: { plate: { lines: ['วิ่ง 21K'] } },
      }),
    ).rejects.toMatchObject({
      error: { details: { reason: 'badCharacter', line: 1, character: 'ว' } },
    });
    expect(repository.projects[0].plate).toEqual({ lines: [] });
  });

  it('checks the text against the new size, and keeps text a later size change no longer fits', async () => {
    const view = await Create();

    // Square 150 mm takes 37 and 41 characters
    const larger = await service.Update({
      id: view.id,
      changes: {
        frame: { sizeMm: 150 },
        plate: { lines: ['a'.repeat(30), 'b'.repeat(30)] },
      },
    });
    const smaller = await service.Update({
      id: view.id,
      changes: { frame: { sizeMm: 100 } },
    });

    expect(larger.plateLimits).toEqual([37, 41]);
    expect(larger.plateFits).toBe(true);
    expect(smaller.plate.lines).toHaveLength(2);
    expect(smaller.plateLimits).toEqual([25]);
    expect(smaller.plateFits).toBe(false);
  });

  it('rejects a filament of another material with INVALID_PAYLOAD', async () => {
    const view = await Create();

    await expect(
      service.Update({
        id: view.id,
        changes: { colors: { filaments: { water: 'bambu-petg-hf-blue' } } },
      }),
    ).rejects.toMatchObject({
      error: {
        code: 'INVALID_PAYLOAD',
        details: { slot: 'water', filamentId: 'bambu-petg-hf-blue' },
      },
    });
  });

  it('moves every slot to PETG when the material changes', async () => {
    const view = await Create();
    const updated = await service.Update({
      id: view.id,
      changes: { colors: { material: 'petg' } },
    });

    expect(updated.colors.material).toBe('petg');
    expect(
      Object.values(updated.palette).every(
        (filament) => filament.material === 'petg',
      ),
    ).toBe(true);
  });

  it('rejects a color change over the limit with TOO_MANY_COLORS', async () => {
    const view = await Create();

    await service.Update({
      id: view.id,
      changes: {
        colors: { filaments: { forest: 'bambu-pla-basic-mistletoe-green' } },
      },
    });

    await expect(
      service.Update({
        id: view.id,
        changes: { colors: { filaments: { urban: 'bambu-pla-basic-gray' } } },
      }),
    ).rejects.toMatchObject({
      error: {
        code: 'TOO_MANY_COLORS',
        details: { colorCount: 5, maxColors: 4 },
      },
    });
    expect(repository.projects[0].colors.filaments.urban).toBe(
      'bambu-pla-basic-beige',
    );

    const updated = await service.Update({
      id: view.id,
      changes: {
        colors: { filaments: { urban: 'bambu-pla-basic-gray' }, maxColors: 7 },
      },
    });

    expect(updated.colors.filaments.urban).toBe('bambu-pla-basic-gray');
    expect(updated.colors.maxColors).toBe(7);
  });

  it('rejects turning buildings on when their filament goes over the limit', async () => {
    const view = await Create();

    await service.Update({
      id: view.id,
      changes: {
        colors: { filaments: { forest: 'bambu-pla-basic-mistletoe-green' } },
      },
    });

    await expect(
      service.Update({
        id: view.id,
        changes: { buildings: { enabled: true } },
      }),
    ).rejects.toMatchObject({ error: { code: 'TOO_MANY_COLORS' } });

    const updated = await service.Update({
      id: view.id,
      changes: {
        buildings: { enabled: true },
        colors: { filaments: { buildings: 'bambu-pla-basic-mistletoe-green' } },
      },
    });

    expect(updated.buildings).toEqual({ enabled: true, mode: 'landmarks' });
  });

  it('rejects invalid changes and unknown projects', async () => {
    expect(() =>
      service.Update({ id: 'x', changes: { frame: { sizeMm: 120 } } as never }),
    ).toThrow();
    await expect(
      service.Update({ id: 'missing', changes: { area: { paddingPct: 5 } } }),
    ).rejects.toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('exports the route file to R2 once and reuses it', async () => {
    const view = await Create();
    const first = await service.ExportRoute({ id: view.id });

    expect(first.path).toBe(`Model/Current/${view.id}/route.json`);
    expect(first.pointCount).toBe(repository.gpxFiles[0].routePath.length);

    const stored = JSON.parse(
      (await storage.GetObject(first.path)).toString('utf8'),
    ) as { coordinates: unknown[]; pointCount: number; gpxFileId: string };

    expect(stored.coordinates).toEqual(repository.gpxFiles[0].routePath);
    expect(stored.pointCount).toBe(first.pointCount);
    expect(stored.gpxFileId).toBe(view.gpxFileId);
    expect(storage.objects.get(first.path)?.contentType).toBe(
      'application/json',
    );

    // An existing file is kept, also by a new instance
    await storage.PutObject(first.path, Buffer.from('kept'), 'text/plain');
    await expect(service.ExportRoute({ id: view.id })).resolves.toEqual(first);
    await expect(NewService().ExportRoute({ id: view.id })).resolves.toEqual(
      first,
    );
    expect((await storage.GetObject(first.path)).toString('utf8')).toBe('kept');
    await expect(service.ExportRoute({ id: 'missing' })).rejects.toMatchObject({
      error: { code: 'NOT_FOUND' },
    });
  });

  it('lists the landmark models in the area and hashes them with buildings on', async () => {
    const created = await Create();
    const Model = (
      id: string,
      point: [number, number],
    ): LandmarkModelRecord => ({
      id,
      name: 'Chedi',
      wikidata: null,
      osmId: 'way/1',
      point,
      rotationDeg: 0,
      file: {
        storedPath: `Base/landmark-models/${id}.stl`,
        originalName: 'chedi.stl',
        bytes: 100,
        triangleCount: 12,
        sizeUnits: [1, 1, 1],
      },
      createdAt: '2026-11-28T00:00:00.000Z',
      updatedAt: '2026-11-28T00:00:00.000Z',
    });
    const off = await service.FindById({ id: created.id });
    const on = await service.Update({
      id: created.id,
      changes: { buildings: { enabled: true } },
    });

    landmarkModels.rows.push(
      Model('11111111-1111-4111-8111-111111111111', [
        on.area.centerLon,
        on.area.centerLat,
      ]),
      Model('22222222-2222-4222-8222-222222222222', [0, 0]),
    );

    const withModel = await service.FindById({ id: created.id });

    expect(off.landmarkModels).toEqual([]);
    expect(withModel.landmarkModels.map((ref) => ref.id)).toEqual([
      '11111111-1111-4111-8111-111111111111',
    ]);
    expect(withModel.landmarkModels[0].storedPath).toBe(
      'Base/landmark-models/11111111-1111-4111-8111-111111111111.stl',
    );
    expect(withModel.configHash).not.toBe(on.configHash);

    const offAgain = await service.Update({
      id: created.id,
      changes: { buildings: { enabled: false } },
    });

    expect(offAgain.configHash).toBe(off.configHash);
  });
});

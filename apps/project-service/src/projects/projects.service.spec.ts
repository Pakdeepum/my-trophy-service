import { readFileSync } from 'node:fs';
import path from 'node:path';
import { RpcException } from '@nestjs/microservices';
import type { StorageService } from '@app/common';
import type {
  GpxFileRecord,
  LandmarkModelRecord,
  ProjectRecord,
} from '@app/contracts';
import { ParseFilaments } from '../filaments/filament-catalog.js';
import type { FilamentsService } from '../filaments/filaments.service.js';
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
const storedPath = 'gpx/0b6e3b4a-1111-4222-8333-944455556666.gpx';

/**
 * In-memory repository for tests.
 */
class MemoryRepository<T extends { id: string }> implements Repository<T> {
  rows: T[] = [];
  failCreate = false;

  /**
   * Find one row by id.
   */
  FindById(id: string): Promise<T | null> {
    return Promise.resolve(this.rows.find((row) => row.id === id) ?? null);
  }

  /**
   * All rows (filter not needed in these tests).
   */
  FindAll(): Promise<T[]> {
    return Promise.resolve([...this.rows]);
  }

  /**
   * Add a row, or fail when `failCreate` is set.
   */
  Create(entity: T): Promise<T> {
    if (this.failCreate) {
      return Promise.reject(new Error('disk full'));
    }

    this.rows.push(entity);

    return Promise.resolve(entity);
  }

  /**
   * Merge a patch into a row.
   */
  Update(id: string, patch: Partial<Omit<T, 'id'>>): Promise<T | null> {
    const index = this.rows.findIndex((row) => row.id === id);

    if (index === -1) {
      return Promise.resolve(null);
    }

    this.rows[index] = { ...this.rows[index], ...patch };

    return Promise.resolve(this.rows[index]);
  }

  /**
   * Remove a row by id.
   */
  Delete(id: string): Promise<boolean> {
    const before = this.rows.length;

    this.rows = this.rows.filter((row) => row.id !== id);

    return Promise.resolve(this.rows.length < before);
  }
}

describe('ProjectsService', () => {
  let projects: MemoryRepository<ProjectRecord>;
  let gpxFiles: MemoryRepository<GpxFileRecord>;
  let landmarkModels: MemoryRepository<LandmarkModelRecord>;
  let fileContent: Buffer;
  let writtenFiles: Map<string, string>;
  let service: ProjectsService;

  beforeEach(() => {
    projects = new MemoryRepository<ProjectRecord>();
    gpxFiles = new MemoryRepository<GpxFileRecord>();
    landmarkModels = new MemoryRepository<LandmarkModelRecord>();
    fileContent = sampleGpx;
    writtenFiles = new Map();

    const storage = {
      ReadFile: () => Promise.resolve(fileContent),
      Stat: (relativePath: string) =>
        Promise.resolve(
          writtenFiles.has(relativePath)
            ? { bytes: writtenFiles.get(relativePath)?.length ?? 0 }
            : null,
        ),
      WriteFile: (relativePath: string, data: string) => {
        writtenFiles.set(relativePath, data);

        return Promise.resolve({ relativePath, bytes: data.length });
      },
    } as unknown as StorageService;

    service = new ProjectsService(
      projects,
      gpxFiles,
      storage,
      filamentsService,
      landmarkModels,
    );
  });

  it('creates a GPX record and a project with defaults', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: sampleGpx.length,
    });

    expect(projects.rows).toHaveLength(1);
    expect(gpxFiles.rows).toHaveLength(1);
    expect(view.name).toBe('Chiang Mai moat loop');
    expect(view.gpxFileId).toBe(gpxFiles.rows[0].id);
    expect(gpxFiles.rows[0].projectId).toBe(view.id);
    expect(view.frame).toEqual({ shape: 'square', sizeMm: 100 });
    expect(view.routeSummary.pointCount).toBe(27);
  });

  it('prefers the user name', async () => {
    const view = await service.CreateFromGpx({
      name: '  My run  ',
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });

    expect(view.name).toBe('My run');
  });

  it('maps an invalid GPX to INVALID_GPX and writes nothing', async () => {
    fileContent = Buffer.from('<kml></kml>');

    const result = service.CreateFromGpx({
      originalName: 'bad.gpx',
      storedPath,
      bytes: 11,
    });

    await expect(result).rejects.toBeInstanceOf(RpcException);
    await expect(result).rejects.toMatchObject({
      error: { code: 'INVALID_GPX', details: { reason: 'NOT_GPX' } },
    });
    expect(projects.rows).toHaveLength(0);
    expect(gpxFiles.rows).toHaveLength(0);
  });

  it('rejects a stored path outside gpx/', async () => {
    await expect(
      service.CreateFromGpx({
        originalName: 'x.gpx',
        storedPath: '../x.gpx',
        bytes: 1,
      }),
    ).rejects.toMatchObject({ error: { code: 'INVALID_PAYLOAD' } });
  });

  it('rolls back the GPX record when the project write fails', async () => {
    projects.failCreate = true;

    await expect(
      service.CreateFromGpx({ originalName: 'moat.gpx', storedPath, bytes: 1 }),
    ).rejects.toThrow('disk full');
    expect(gpxFiles.rows).toHaveLength(0);
  });

  it('throws NOT_FOUND for an unknown project', async () => {
    await expect(service.FindById({ id: 'missing' })).rejects.toMatchObject({
      error: { code: 'NOT_FOUND' },
    });
  });

  it('returns the route as a GeoJSON Feature', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });
    const route = await service.GetRoute({ id: view.id });

    expect(route.type).toBe('Feature');
    expect(route.geometry.type).toBe('LineString');
    expect(route.geometry.coordinates.length).toBeGreaterThan(1);
    expect(route.bbox).toEqual([98.9805, 18.7835, 98.9945, 18.7955]);
  });

  it('updates settings, refits the area and returns the frame outline', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });
    const updated = await service.Update({
      id: view.id,
      changes: { frame: { shape: 'hexagon' }, area: { paddingPct: 20 } },
    });

    expect(view.frameOutline.geometry.coordinates[0]).toHaveLength(5);
    expect(updated.frame.shape).toBe('hexagon');
    expect(updated.area.paddingPct).toBe(20);
    expect(updated.area.sizeMeters).toBeGreaterThan(view.area.sizeMeters);
    expect(updated.frameOutline.geometry.coordinates[0]).toHaveLength(7);
    expect(projects.rows[0].frame.shape).toBe('hexagon');
  });

  it('saves a route width change', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });
    const updated = await service.Update({
      id: view.id,
      changes: { route: { widthMm: 0.5 } },
    });

    expect(updated.route).toEqual({ widthMm: 0.5 });
    expect(projects.rows[0].route).toEqual({ widthMm: 0.5 });
  });

  it('fills buildings defaults for old rows and saves the toggle', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });
    const { buildings: _buildings, ...oldRow } = projects.rows[0];

    projects.rows[0] = {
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
    expect(projects.rows[0].buildings).toEqual({
      enabled: false,
      mode: 'cityBlocks',
    });
    expect(projects.rows[0].print).toEqual({ nozzleMm: 0.4 });
    expect(projects.rows[0].colors.filaments).toEqual(
      DefaultSlotFilaments('pla'),
    );
  });

  it('stores a nozzle change', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });
    const updated = await service.Update({
      id: view.id,
      changes: { print: { nozzleMm: 0.2 } },
    });

    expect(view.print).toEqual({ nozzleMm: 0.4 });
    expect(updated.print).toEqual({ nozzleMm: 0.2 });
    expect(projects.rows[0].print).toEqual({ nozzleMm: 0.2 });
  });

  it('starts new projects with buildings off and returns the palette and config hash', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });

    expect(view.buildings).toEqual({ enabled: false, mode: 'landmarks' });
    expect(projects.rows[0].buildings).toEqual({
      enabled: false,
      mode: 'landmarks',
    });
    expect(view.palette.water.hex).toBe('#0056b8');
    expect(view.configHash).toHaveLength(16);
  });

  it('changes the config hash with a printed filament, not with the base', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });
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
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });

    // Square 100 mm: one line of 25 characters
    expect(view.plate).toEqual({ lines: [] });
    expect(view.plateLimits).toEqual([25]);
    expect(view.plateFits).toBe(true);
    expect(view.palette.plate.name).toBe('Black');
    expect(view.palette.plateText.name).toBe('Jade White');
  });

  it('saves nameplate text and colors without changing the config hash', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });
    const updated = await service.Update({
      id: view.id,
      changes: {
        plate: { lines: ['Amazing thailand marathon', ''] },
        colors: { filaments: { plate: 'bambu-pla-basic-orange' } },
      },
    });

    expect(updated.plate).toEqual({ lines: ['Amazing thailand marathon'] });
    expect(projects.rows[0].plate).toEqual({
      lines: ['Amazing thailand marathon'],
    });
    expect(updated.palette.plate.name).toBe('Orange');
    expect(updated.configHash).toBe(view.configHash);
  });

  it('rejects nameplate text that does not fit with INVALID_PLATE_TEXT', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });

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
    expect(projects.rows[0].plate).toEqual({ lines: [] });
  });

  it('checks the text against the new size, and keeps text a later size change no longer fits', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });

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
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });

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
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });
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
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });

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
    expect(projects.rows[0].colors.filaments.urban).toBe(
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
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });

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

  it('exports the route file once and reuses it', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });
    const first = await service.ExportRoute({ id: view.id });

    expect(first.path).toBe(`routes/${view.gpxFileId}.json`);
    expect(first.pointCount).toBe(gpxFiles.rows[0].routePath.length);

    const stored = JSON.parse(writtenFiles.get(first.path) ?? '{}') as {
      coordinates: unknown[];
      pointCount: number;
    };

    expect(stored.coordinates).toEqual(gpxFiles.rows[0].routePath);
    expect(stored.pointCount).toBe(first.pointCount);

    writtenFiles.set(first.path, 'kept');

    await expect(service.ExportRoute({ id: view.id })).resolves.toEqual(first);
    expect(writtenFiles.get(first.path)).toBe('kept');
    await expect(service.ExportRoute({ id: 'missing' })).rejects.toMatchObject({
      error: { code: 'NOT_FOUND' },
    });
  });

  it('lists the landmark models in the area and hashes them with buildings on', async () => {
    const created = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });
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
        storedPath: `landmark-models/${id}.stl`,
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
      'landmark-models/11111111-1111-4111-8111-111111111111.stl',
    );
    expect(withModel.configHash).not.toBe(on.configHash);

    const offAgain = await service.Update({
      id: created.id,
      changes: { buildings: { enabled: false } },
    });

    expect(offAgain.configHash).toBe(off.configHash);
  });
});

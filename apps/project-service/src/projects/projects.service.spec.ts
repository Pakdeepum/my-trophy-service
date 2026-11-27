import { readFileSync } from 'node:fs';
import path from 'node:path';
import { RpcException } from '@nestjs/microservices';
import type { StorageService } from '@app/common';
import type { GpxFileRecord, ProjectRecord } from '@app/contracts';
import type { Repository } from '../persistence/repository.js';
import { ProjectsService } from './projects.service.js';

const sampleGpx = readFileSync(
  path.join(process.cwd(), 'test', 'fixtures', 'sample.gpx'),
);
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
  let fileContent: Buffer;
  let writtenFiles: Map<string, string>;
  let service: ProjectsService;

  beforeEach(() => {
    projects = new MemoryRepository<ProjectRecord>();
    gpxFiles = new MemoryRepository<GpxFileRecord>();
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

    service = new ProjectsService(projects, gpxFiles, storage);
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

    expect(updated.route).toEqual({ widthMm: 0.5, heightMm: 0.8 });
    expect(projects.rows[0].route).toEqual({ widthMm: 0.5, heightMm: 0.8 });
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

    expect(loaded.buildings).toEqual({ enabled: true });
    expect(loaded.colors.buildingColor).toBe('#e0e0e0');
    expect(loaded.colors.maxColors).toBe(4);
    expect(listed.buildings).toEqual({ enabled: true });
    expect(updated.buildings).toEqual({ enabled: false });
    expect(projects.rows[0].buildings).toEqual({ enabled: false });
    expect(projects.rows[0].colors.buildingColor).toBe('#e0e0e0');
    expect(projects.rows[0].colors.terrainColors.forest).toBe('#c9b38f');
    expect(projects.rows[0].colors.maxColors).toBe(4);
  });

  it('starts new projects with buildings off', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });

    expect(view.buildings).toEqual({ enabled: false });
    expect(projects.rows[0].buildings).toEqual({ enabled: false });
  });

  it('rejects a color change over the limit with TOO_MANY_COLORS', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });

    await service.Update({
      id: view.id,
      changes: { colors: { terrainColors: { forest: '#2e7d32' } } },
    });

    await expect(
      service.Update({
        id: view.id,
        changes: { colors: { terrainColors: { urban: '#9e9e9e' } } },
      }),
    ).rejects.toMatchObject({
      error: {
        code: 'TOO_MANY_COLORS',
        details: { colorCount: 5, maxColors: 4 },
      },
    });
    expect(projects.rows[0].colors.terrainColors.urban).toBe('#c9b38f');

    const updated = await service.Update({
      id: view.id,
      changes: {
        colors: { terrainColors: { urban: '#9e9e9e' }, maxColors: 7 },
      },
    });

    expect(updated.colors.terrainColors.urban).toBe('#9e9e9e');
    expect(updated.colors.maxColors).toBe(7);
  });

  it('rejects turning buildings on when their color goes over the limit', async () => {
    const view = await service.CreateFromGpx({
      originalName: 'moat.gpx',
      storedPath,
      bytes: 1,
    });

    await service.Update({
      id: view.id,
      changes: { colors: { terrainColors: { forest: '#2e7d32' } } },
    });

    await expect(
      service.Update({ id: view.id, changes: { buildings: { enabled: true } } }),
    ).rejects.toMatchObject({ error: { code: 'TOO_MANY_COLORS' } });

    const updated = await service.Update({
      id: view.id,
      changes: {
        buildings: { enabled: true },
        colors: { buildingColor: '#2e7d32' },
      },
    });

    expect(updated.buildings).toEqual({ enabled: true });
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
});

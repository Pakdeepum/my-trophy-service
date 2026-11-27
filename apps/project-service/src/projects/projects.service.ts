import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  BuildFrameOutlineFeature,
  CountPrintColors,
  CreateRpcError,
  IsErrnoCode,
  RouteFilePath,
  StorageService,
} from '@app/common';
import {
  apiErrorCodes,
  gpxUpload,
  type CreateProjectPayload,
  type GpxFileRecord,
  type ProjectIdPayload,
  type ProjectRecord,
  type ProjectView,
  type RouteFeature,
  type RouteFileRef,
  type StoredRouteFile,
  type UpdateProjectPayload,
} from '@app/contracts';
import { GpxParseError, ParseGpx, type ParsedGpx } from '../gpx/gpx-parser.js';
import { RunSerialized } from '../persistence/json-file-io.js';
import type { Repository } from '../persistence/repository.js';
import { repositoryTokens } from '../persistence/repository-tokens.js';
import {
  BuildDefaultProject,
  WithProjectDefaults,
} from './project-defaults.js';
import {
  ApplyProjectChanges,
  ValidateProjectChanges,
  WorsensColorLimit,
} from './project-update.js';

const storedGpxPathPattern = /^gpx\/[0-9a-f-]{36}\.gpx$/;
const maxOriginalNameLength = 255;

/**
 * Join a project with its GPX file record into the view sent to the frontend.
 */
function ToProjectView(
  project: ProjectRecord,
  gpxFile: GpxFileRecord,
): ProjectView {
  return {
    ...project,
    routeSummary: {
      originalName: gpxFile.originalName,
      pointCount: gpxFile.pointCount,
      distanceMeters: gpxFile.distanceMeters,
      bbox: gpxFile.bbox,
      source: gpxFile.source,
    },
    frameOutline: BuildFrameOutlineFeature(project),
  };
}

/**
 * Project use cases: create from an uploaded GPX file, list, get, get route.
 */
@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);

  constructor(
    @Inject(repositoryTokens.project)
    private readonly projectRepository: Repository<ProjectRecord>,
    @Inject(repositoryTokens.gpxFile)
    private readonly gpxFileRepository: Repository<GpxFileRecord>,
    private readonly storageService: StorageService,
  ) {}

  /**
   * Create a project from a GPX file the gateway already saved to storage.
   * Writes the GPX record first; removes it again if the project write fails.
   */
  async CreateFromGpx(payload: CreateProjectPayload): Promise<ProjectView> {
    this.ValidateCreatePayload(payload);

    const parsed = await this.ReadAndParse(payload.storedPath);
    const now = new Date().toISOString();
    const projectId = randomUUID();
    const gpxFileId = randomUUID();
    const gpxFile: GpxFileRecord = {
      id: gpxFileId,
      projectId,
      originalName: payload.originalName,
      storedPath: payload.storedPath,
      bytes: payload.bytes,
      source: parsed.source,
      segmentCount: parsed.segmentCount,
      pointCount: parsed.pointCount,
      skippedPoints: parsed.skippedPoints,
      distanceMeters: parsed.distanceMeters,
      bbox: parsed.bbox,
      routePath: parsed.routePath,
      uploadedAt: now,
    };
    const project = BuildDefaultProject({
      id: projectId,
      name: this.PickName(payload, parsed),
      gpxFileId,
      bbox: parsed.bbox,
      now,
    });

    await this.gpxFileRepository.Create(gpxFile);

    try {
      await this.projectRepository.Create(project);
    } catch (error) {
      await this.gpxFileRepository.Delete(gpxFileId).catch((rollbackError) => {
        this.logger.error(
          `Rollback of GPX record ${gpxFileId} failed`,
          rollbackError,
        );
      });

      throw error;
    }

    return ToProjectView(project, gpxFile);
  }

  /**
   * All projects, newest first, with their route summaries.
   */
  async FindAll(): Promise<ProjectView[]> {
    const [projects, gpxFiles] = await Promise.all([
      this.projectRepository.FindAll(),
      this.gpxFileRepository.FindAll(),
    ]);
    const gpxFileById = new Map(gpxFiles.map((file) => [file.id, file]));
    const views: ProjectView[] = [];

    for (const project of projects) {
      const gpxFile = gpxFileById.get(project.gpxFileId);

      if (!gpxFile) {
        this.logger.warn(`Project ${project.id} has no GPX record; skipped`);
        continue;
      }

      views.push(ToProjectView(WithProjectDefaults(project), gpxFile));
    }

    return views.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * One project with its route summary. Throws NOT_FOUND.
   */
  async FindById(payload: ProjectIdPayload): Promise<ProjectView> {
    const { project, gpxFile } = await this.LoadProject(payload);

    return ToProjectView(project, gpxFile);
  }

  /**
   * Change frame, padding, exaggeration, route width, the buildings toggle or
   * the colors. Updates of one project run one at a time so two quick PATCHes
   * cannot overwrite each other. The stored row gets the filled-in defaults too.
   * Throws INVALID_PAYLOAD, NOT_FOUND, or TOO_MANY_COLORS when the change puts
   * the project further over its color limit.
   */
  Update(payload: UpdateProjectPayload): Promise<ProjectView> {
    if (!ValidateProjectChanges(payload?.changes)) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'Invalid project changes',
      );
    }

    return RunSerialized(`project:${String(payload.id)}`, async () => {
      const { project, gpxFile } = await this.LoadProject(payload);
      const changed = ApplyProjectChanges(
        project,
        gpxFile.bbox,
        payload.changes,
        new Date().toISOString(),
      );

      if (WorsensColorLimit(project, changed)) {
        throw CreateRpcError(
          apiErrorCodes.tooManyColors,
          'Too many print colors',
          {
            colorCount: CountPrintColors(changed),
            maxColors: changed.colors.maxColors,
          },
        );
      }

      const saved = await this.projectRepository.Update(project.id, {
        area: changed.area,
        frame: changed.frame,
        terrain: changed.terrain,
        route: changed.route,
        buildings: changed.buildings,
        colors: changed.colors,
        updatedAt: changed.updatedAt,
      });

      if (!saved) {
        throw CreateRpcError(
          apiErrorCodes.notFound,
          `Project ${project.id} not found`,
        );
      }

      return ToProjectView(saved, gpxFile);
    });
  }

  /**
   * Route of a project as a GeoJSON Feature. Throws NOT_FOUND.
   */
  async GetRoute(payload: ProjectIdPayload): Promise<RouteFeature> {
    const { project, gpxFile } = await this.LoadProject(payload);

    return {
      type: 'Feature',
      bbox: gpxFile.bbox,
      geometry: { type: 'LineString', coordinates: gpxFile.routePath },
      properties: {
        projectId: project.id,
        distanceMeters: gpxFile.distanceMeters,
        pointCount: gpxFile.pointCount,
      },
    };
  }

  /**
   * Write the route points of a project to `routes/<gpxFileId>.json` for
   * model-service, and return the path. A GPX upload never changes, so an
   * existing file is reused. Writes for one upload run one at a time.
   * Throws NOT_FOUND.
   */
  async ExportRoute(payload: ProjectIdPayload): Promise<RouteFileRef> {
    const { gpxFile } = await this.LoadProject(payload);
    const routePath = RouteFilePath(gpxFile.id);
    const pointCount = gpxFile.routePath.length;

    return RunSerialized(`route:${gpxFile.id}`, async () => {
      const existing = await this.storageService.Stat(routePath);

      if (!existing) {
        const file: StoredRouteFile = {
          version: 1,
          gpxFileId: gpxFile.id,
          pointCount,
          coordinates: gpxFile.routePath,
        };

        await this.storageService.WriteFile(routePath, JSON.stringify(file));
      }

      return { path: routePath, pointCount };
    });
  }

  /**
   * Load a project (with defaults for settings added later) and its GPX
   * record. Throws NOT_FOUND when either is missing.
   */
  private async LoadProject(
    payload: ProjectIdPayload,
  ): Promise<{ project: ProjectRecord; gpxFile: GpxFileRecord }> {
    const id = typeof payload?.id === 'string' ? payload.id : '';
    const stored = id ? await this.projectRepository.FindById(id) : null;

    if (!stored) {
      throw CreateRpcError(apiErrorCodes.notFound, `Project ${id} not found`);
    }

    const project = WithProjectDefaults(stored);

    const gpxFile = await this.gpxFileRepository.FindById(project.gpxFileId);

    if (!gpxFile) {
      throw CreateRpcError(
        apiErrorCodes.notFound,
        `GPX file of project ${id} not found`,
      );
    }

    return { project, gpxFile };
  }

  /**
   * Reject payloads that did not come from the gateway upload flow.
   */
  private ValidateCreatePayload(payload: CreateProjectPayload): void {
    const valid =
      typeof payload?.storedPath === 'string' &&
      storedGpxPathPattern.test(payload.storedPath) &&
      typeof payload.originalName === 'string' &&
      payload.originalName.length <= maxOriginalNameLength &&
      typeof payload.bytes === 'number' &&
      (payload.name === undefined ||
        (typeof payload.name === 'string' &&
          payload.name.length <= gpxUpload.maxNameLength));

    if (!valid) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'Invalid create payload',
      );
    }
  }

  /**
   * Read the stored GPX file and parse it. Maps parse errors to INVALID_GPX.
   */
  private async ReadAndParse(storedPath: string): Promise<ParsedGpx> {
    let buffer: Buffer;

    try {
      buffer = await this.storageService.ReadFile(storedPath);
    } catch (error) {
      if (IsErrnoCode(error, 'ENOENT')) {
        throw CreateRpcError(
          apiErrorCodes.invalidPayload,
          `Stored file ${storedPath} not found`,
        );
      }

      throw error;
    }

    try {
      return ParseGpx(buffer);
    } catch (error) {
      if (error instanceof GpxParseError) {
        throw CreateRpcError(apiErrorCodes.invalidGpx, error.message, {
          reason: error.reason,
        });
      }

      throw error;
    }
  }

  /**
   * Project name: user input, else GPX name, else file name without extension.
   */
  private PickName(payload: CreateProjectPayload, parsed: ParsedGpx): string {
    const fileName = path.parse(payload.originalName).name.trim();
    const name = payload.name?.trim() || parsed.name || fileName || 'GPX';

    return name.slice(0, gpxUpload.maxNameLength);
  }
}

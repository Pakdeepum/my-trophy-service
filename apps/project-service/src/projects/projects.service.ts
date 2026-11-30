import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  BuildFrameOutlineFeature,
  ComputeModelConfigHash,
  CountPrintColors,
  CreateRpcError,
  DescribePlateTextProblem,
  FindPlateTextProblem,
  IsErrnoCode,
  PlateLineLimits,
  RouteFilePath,
  StorageService,
} from '@app/common';
import {
  apiErrorCodes,
  colorSlots,
  gpxUpload,
  type Bbox,
  type CreateProjectPayload,
  type Filament,
  type GpxFileRecord,
  type LandmarkModelRecord,
  type LandmarkModelRef,
  type ProjectIdPayload,
  type ProjectRecord,
  type ProjectView,
  type RouteFeature,
  type RouteFileRef,
  type SlotPalette,
  type StoredRouteFile,
  type UpdateProjectPayload,
} from '@app/contracts';
import { FilamentsService } from '../filaments/filaments.service.js';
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
  FilamentChangeError,
  ValidateProjectChanges,
  WorsensColorLimit,
} from './project-update.js';

const storedGpxPathPattern = /^gpx\/[0-9a-f-]{36}\.gpx$/;
const maxOriginalNameLength = 255;

/**
 * Catalog filament of every slot. The project went through
 * `WithProjectDefaults`, so a missing id means the default filaments are
 * missing from the catalog (a broken seed), which is a server error.
 */
function PaletteOf(
  project: ProjectRecord,
  catalog: ReadonlyMap<string, Filament>,
): SlotPalette {
  const entries = colorSlots.map((slot) => {
    const id = project.colors.filaments[slot];
    const filament = catalog.get(id);

    if (!filament) {
      throw new Error(`Filament ${id} of ${slot} is not in the catalog`);
    }

    return [slot, filament] as const;
  });

  return Object.fromEntries(entries) as SlotPalette;
}

/**
 * The landmark models whose point lies in a bbox, oldest first, as refs
 * (the print fields only).
 */
function LandmarkModelRefsIn(
  records: readonly LandmarkModelRecord[],
  bbox: Bbox,
): LandmarkModelRef[] {
  const [minLon, minLat, maxLon, maxLat] = bbox;

  return records
    .filter(
      ({ point: [lon, lat] }) =>
        lon >= minLon && lon <= maxLon && lat >= minLat && lat <= maxLat,
    )
    .sort(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    )
    .map((record) => ({
      id: record.id,
      osmId: record.osmId,
      wikidata: record.wikidata,
      point: record.point,
      rotationDeg: record.rotationDeg,
      storedPath: record.file.storedPath,
      createdAt: record.createdAt,
    }));
}

/**
 * Join a project with its GPX file record into the view sent to the frontend,
 * with the palette, the landmark models in its outline's bbox, the config
 * hash a model of these settings gets, and the nameplate line limits of the
 * shape and size (plus whether the stored text fits them).
 */
function ToProjectView(
  project: ProjectRecord,
  gpxFile: GpxFileRecord,
  catalog: ReadonlyMap<string, Filament>,
  landmarkModels: readonly LandmarkModelRecord[],
): ProjectView {
  const palette = PaletteOf(project, catalog);
  const frameOutline = BuildFrameOutlineFeature(project);
  const refs = LandmarkModelRefsIn(landmarkModels, frameOutline.bbox);

  return {
    ...project,
    routeSummary: {
      originalName: gpxFile.originalName,
      pointCount: gpxFile.pointCount,
      distanceMeters: gpxFile.distanceMeters,
      bbox: gpxFile.bbox,
      source: gpxFile.source,
    },
    frameOutline,
    palette,
    configHash: ComputeModelConfigHash({
      ...project,
      palette,
      landmarkModels: refs,
    }),
    landmarkModels: refs,
    plateLimits: PlateLineLimits(project.frame.shape, project.frame.sizeMm),
    plateFits:
      FindPlateTextProblem(
        project.frame.shape,
        project.frame.sizeMm,
        project.plate.lines,
      ) === null,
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
    private readonly filamentsService: FilamentsService,
    @Inject(repositoryTokens.landmarkModel)
    private readonly landmarkModelRepository: Repository<LandmarkModelRecord>,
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

    return ToProjectView(
      project,
      gpxFile,
      await this.filamentsService.Catalog(),
      await this.landmarkModelRepository.FindAll(),
    );
  }

  /**
   * All projects, newest first, with their route summaries.
   */
  async FindAll(): Promise<ProjectView[]> {
    const [projects, gpxFiles, catalog, landmarkModels] = await Promise.all([
      this.projectRepository.FindAll(),
      this.gpxFileRepository.FindAll(),
      this.filamentsService.Catalog(),
      this.landmarkModelRepository.FindAll(),
    ]);
    const gpxFileById = new Map(gpxFiles.map((file) => [file.id, file]));
    const views: ProjectView[] = [];

    for (const project of projects) {
      const gpxFile = gpxFileById.get(project.gpxFileId);

      if (!gpxFile) {
        this.logger.warn(`Project ${project.id} has no GPX record; skipped`);
        continue;
      }

      views.push(
        ToProjectView(
          WithProjectDefaults(project, catalog),
          gpxFile,
          catalog,
          landmarkModels,
        ),
      );
    }

    return views.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * One project with its route summary. Throws NOT_FOUND.
   */
  async FindById(payload: ProjectIdPayload): Promise<ProjectView> {
    const { project, gpxFile, catalog } = await this.LoadProject(payload);

    return ToProjectView(
      project,
      gpxFile,
      catalog,
      await this.landmarkModelRepository.FindAll(),
    );
  }

  /**
   * Change frame, padding, exaggeration, route width, the buildings and roads
   * toggles or the colors. Updates of one project run one at a time so two quick PATCHes
   * cannot overwrite each other. The stored row gets the filled-in defaults too.
   * Throws INVALID_PAYLOAD (also for a filament that is unknown, of another
   * material or no longer available), NOT_FOUND, TOO_MANY_COLORS when the
   * change puts the project further over its color limit, or
   * INVALID_PLATE_TEXT when sent nameplate lines do not fit the resulting
   * shape and size (`details.reason`). A shape or size change alone keeps
   * the stored text, even when it no longer fits (the view marks it).
   */
  Update(payload: UpdateProjectPayload): Promise<ProjectView> {
    if (!ValidateProjectChanges(payload?.changes)) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'Invalid project changes',
      );
    }

    return RunSerialized(`project:${String(payload.id)}`, async () => {
      const { project, gpxFile, catalog } = await this.LoadProject(payload);
      const changed = this.ApplyChanges(project, gpxFile, payload, catalog);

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

      // Sent nameplate text must fit the shape and size after this change
      const plateProblem =
        payload.changes.plate?.lines === undefined
          ? null
          : FindPlateTextProblem(
              changed.frame.shape,
              changed.frame.sizeMm,
              changed.plate.lines,
            );

      if (plateProblem) {
        throw CreateRpcError(
          apiErrorCodes.invalidPlateText,
          DescribePlateTextProblem(plateProblem),
          { ...plateProblem },
        );
      }

      const saved = await this.projectRepository.Update(project.id, {
        area: changed.area,
        frame: changed.frame,
        terrain: changed.terrain,
        route: changed.route,
        buildings: changed.buildings,
        roads: changed.roads,
        print: changed.print,
        colors: changed.colors,
        plate: changed.plate,
        updatedAt: changed.updatedAt,
      });

      if (!saved) {
        throw CreateRpcError(
          apiErrorCodes.notFound,
          `Project ${project.id} not found`,
        );
      }

      return ToProjectView(
        WithProjectDefaults(saved, catalog),
        gpxFile,
        catalog,
        await this.landmarkModelRepository.FindAll(),
      );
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
   * Apply PATCH changes. A filament that cannot be used becomes
   * INVALID_PAYLOAD with the slot and the filament id.
   */
  private ApplyChanges(
    project: ProjectRecord,
    gpxFile: GpxFileRecord,
    payload: UpdateProjectPayload,
    catalog: ReadonlyMap<string, Filament>,
  ): ProjectRecord {
    try {
      return ApplyProjectChanges(
        project,
        gpxFile.bbox,
        payload.changes,
        new Date().toISOString(),
        catalog,
      );
    } catch (error) {
      if (error instanceof FilamentChangeError) {
        throw CreateRpcError(apiErrorCodes.invalidPayload, error.message, {
          slot: error.slot,
          filamentId: error.filamentId,
        });
      }

      throw error;
    }
  }

  /**
   * Load a project (with defaults for settings added later), its GPX record
   * and the filament catalog. Throws NOT_FOUND when either record is missing.
   */
  private async LoadProject(payload: ProjectIdPayload): Promise<{
    project: ProjectRecord;
    gpxFile: GpxFileRecord;
    catalog: Map<string, Filament>;
  }> {
    const id = typeof payload?.id === 'string' ? payload.id : '';
    const [stored, catalog] = await Promise.all([
      id ? this.projectRepository.FindById(id) : null,
      this.filamentsService.Catalog(),
    ]);

    if (!stored) {
      throw CreateRpcError(apiErrorCodes.notFound, `Project ${id} not found`);
    }

    const project = WithProjectDefaults(stored, catalog);

    const gpxFile = await this.gpxFileRepository.FindById(project.gpxFileId);

    if (!gpxFile) {
      throw CreateRpcError(
        apiErrorCodes.notFound,
        `GPX file of project ${id} not found`,
      );
    }

    return { project, gpxFile, catalog };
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

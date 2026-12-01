import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  BuildFrameOutlineFeature,
  CallObjectStorage,
  ComputeModelConfigHash,
  CountPrintColors,
  CreateRpcError,
  DescribePlateTextProblem,
  FileClientService,
  FindPlateTextProblem,
  IsProjectGpxKey,
  IsUuid,
  ObjectStorageService,
  PlateLineLimits,
} from '@app/common';
import {
  apiErrorCodes,
  colorSlots,
  gpxUpload,
  type Bbox,
  type CreateProjectPayload,
  type Filament,
  type GpxFileRecord,
  type GpxFileSummary,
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
import type { ProjectRepository } from '../persistence/project-repository.js';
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

// docs_type and file name of the route file (docs/database-spec.md 3.1)
const routeDocsType = 'ROUTE_JSON';
const routeFileName = 'route.json';
const routeContentType = 'application/json';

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
  gpxFile: GpxFileSummary,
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
 * Project use cases: create from an uploaded GPX file, list, get, update,
 * get the route and export it for the other services.
 */
@Injectable()
export class ProjectsService {
  // Route files already in R2, by project id (a GPX upload never changes)
  private readonly exportedRoutes = new Map<string, RouteFileRef>();

  constructor(
    @Inject(repositoryTokens.project)
    private readonly projectRepository: ProjectRepository,
    private readonly objectStorage: ObjectStorageService,
    private readonly fileClientService: FileClientService,
    private readonly filamentsService: FilamentsService,
    @Inject(repositoryTokens.landmarkModel)
    private readonly landmarkModelRepository: Repository<LandmarkModelRecord>,
  ) {}

  /**
   * Create a project from a GPX file the gateway already uploaded to R2
   * under the new project's id and registered (`docs_file`). Reads and
   * parses the file, then stores the project and its GPX row together.
   */
  async CreateFromGpx(payload: CreateProjectPayload): Promise<ProjectView> {
    this.ValidateCreatePayload(payload);

    const upload = await this.projectRepository.FindGpxUpload(payload.fileId);

    if (!upload || !IsProjectGpxKey(upload.objectKey, payload.projectId)) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        `File ${payload.fileId} is not a GPX upload of project ${payload.projectId}`,
      );
    }

    const parsed = await this.ReadAndParse(upload.objectKey);
    const now = new Date().toISOString();
    const originalName =
      upload.originalName ?? path.posix.basename(upload.objectKey);
    const gpxFile: GpxFileRecord = {
      id: randomUUID(),
      projectId: payload.projectId,
      fileId: upload.fileId,
      objectKey: upload.objectKey,
      originalName,
      bytes: upload.bytes,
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
      id: payload.projectId,
      name: this.PickName(payload.name, originalName, parsed),
      gpxFileId: gpxFile.id,
      bbox: parsed.bbox,
      now,
    });

    await this.projectRepository.Create(project, gpxFile);

    const [catalog, landmarkModels] = await Promise.all([
      this.filamentsService.Catalog(),
      this.landmarkModelRepository.FindAll(),
    ]);

    return ToProjectView(project, gpxFile, catalog, landmarkModels);
  }

  /**
   * All projects, newest first, with their route summaries.
   */
  async FindAll(): Promise<ProjectView[]> {
    const [stored, catalog, landmarkModels] = await Promise.all([
      this.projectRepository.FindAll(),
      this.filamentsService.Catalog(),
      this.landmarkModelRepository.FindAll(),
    ]);
    const views = stored.map(({ project, gpxFile }) =>
      ToProjectView(
        WithProjectDefaults(project, catalog),
        gpxFile,
        catalog,
        landmarkModels,
      ),
    );

    return views.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * One project with its route summary. Throws NOT_FOUND.
   */
  async FindById(payload: ProjectIdPayload): Promise<ProjectView> {
    const id = typeof payload?.id === 'string' ? payload.id : '';
    const [stored, catalog, landmarkModels] = await Promise.all([
      this.projectRepository.FindById(id),
      this.filamentsService.Catalog(),
      this.landmarkModelRepository.FindAll(),
    ]);

    if (!stored) {
      throw CreateRpcError(apiErrorCodes.notFound, `Project ${id} not found`);
    }

    return ToProjectView(
      WithProjectDefaults(stored.project, catalog),
      stored.gpxFile,
      catalog,
      landmarkModels,
    );
  }

  /**
   * Change frame, padding, exaggeration, route width, the buildings and roads
   * toggles or the colors. The project row is locked while the change is
   * applied, so two quick PATCHes cannot overwrite each other (on any
   * instance). The stored row gets the filled-in defaults too.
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

    return this.ApplyUpdate(payload);
  }

  /**
   * Route of a project as a GeoJSON Feature. Throws NOT_FOUND.
   */
  async GetRoute(payload: ProjectIdPayload): Promise<RouteFeature> {
    const gpxFile = await this.RequireGpxFile(payload);

    return {
      type: 'Feature',
      bbox: gpxFile.bbox,
      geometry: { type: 'LineString', coordinates: gpxFile.routePath },
      properties: {
        projectId: gpxFile.projectId,
        distanceMeters: gpxFile.distanceMeters,
        pointCount: gpxFile.pointCount,
      },
    };
  }

  /**
   * Write the route points of a project to R2 for terrain-service and
   * model-service (`ROUTE_JSON`: `Model/Current/<projectId>/route.json`)
   * and return the key. A GPX upload never changes, so an existing file is
   * reused, and a project exported once is answered from memory.
   * Throws NOT_FOUND, STORAGE_UNAVAILABLE.
   */
  async ExportRoute(payload: ProjectIdPayload): Promise<RouteFileRef> {
    const cached =
      typeof payload?.id === 'string'
        ? this.exportedRoutes.get(payload.id)
        : undefined;

    if (cached) {
      return cached;
    }

    const gpxFile = await this.RequireGpxFile(payload);
    const { key } = await this.fileClientService.ResolveKey({
      docsTypeCode: routeDocsType,
      vars: { projectId: gpxFile.projectId },
      fileName: routeFileName,
    });
    const ref: RouteFileRef = {
      path: key,
      pointCount: gpxFile.routePath.length,
    };
    const existing = await CallObjectStorage(() =>
      this.objectStorage.HeadObject(key),
    );

    if (!existing) {
      const file: StoredRouteFile = {
        version: 1,
        gpxFileId: gpxFile.id,
        pointCount: ref.pointCount,
        coordinates: gpxFile.routePath,
      };

      await CallObjectStorage(() =>
        this.objectStorage.PutObject(
          key,
          Buffer.from(JSON.stringify(file)),
          routeContentType,
        ),
      );
    }

    this.exportedRoutes.set(gpxFile.projectId, ref);

    return ref;
  }

  /**
   * Apply checked changes inside the repository's lock. The catalog and the
   * landmark models are read first, so the lock is held only for the change.
   */
  private async ApplyUpdate(
    payload: UpdateProjectPayload,
  ): Promise<ProjectView> {
    const id = typeof payload.id === 'string' ? payload.id : '';
    const [catalog, landmarkModels] = await Promise.all([
      this.filamentsService.Catalog(),
      this.landmarkModelRepository.FindAll(),
    ]);
    const saved = await this.projectRepository.UpdateLocked(id, (stored) => {
      const project = WithProjectDefaults(stored.project, catalog);
      const changed = this.ApplyChanges(
        project,
        stored.gpxFile,
        payload,
        catalog,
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

      return changed;
    });

    if (!saved) {
      throw CreateRpcError(apiErrorCodes.notFound, `Project ${id} not found`);
    }

    return ToProjectView(
      WithProjectDefaults(saved.project, catalog),
      saved.gpxFile,
      catalog,
      landmarkModels,
    );
  }

  /**
   * Apply PATCH changes. A filament that cannot be used becomes
   * INVALID_PAYLOAD with the slot and the filament id.
   */
  private ApplyChanges(
    project: ProjectRecord,
    gpxFile: GpxFileSummary,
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
   * The GPX upload of a project with its route points. Throws NOT_FOUND.
   */
  private async RequireGpxFile(
    payload: ProjectIdPayload,
  ): Promise<GpxFileRecord> {
    const id = typeof payload?.id === 'string' ? payload.id : '';
    const gpxFile = await this.projectRepository.FindGpxFile(id);

    if (!gpxFile) {
      throw CreateRpcError(apiErrorCodes.notFound, `Project ${id} not found`);
    }

    return gpxFile;
  }

  /**
   * Reject payloads that did not come from the gateway upload flow.
   */
  private ValidateCreatePayload(payload: CreateProjectPayload): void {
    const valid =
      IsUuid(payload?.projectId) &&
      IsUuid(payload.fileId) &&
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
   * Read the uploaded GPX file from R2 and parse it. A missing file is
   * INVALID_PAYLOAD, parse errors INVALID_GPX, an R2 failure
   * STORAGE_UNAVAILABLE.
   */
  private async ReadAndParse(key: string): Promise<ParsedGpx> {
    const buffer = await CallObjectStorage(() =>
      this.objectStorage.GetObjectOrNull(key),
    );

    if (!buffer) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        `Stored file ${key} not found`,
      );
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
  private PickName(
    name: string | undefined,
    originalName: string,
    parsed: ParsedGpx,
  ): string {
    const fileName = path.parse(originalName).name.trim();
    const picked = name?.trim() || parsed.name || fileName || 'GPX';

    return picked.slice(0, gpxUpload.maxNameLength);
  }
}

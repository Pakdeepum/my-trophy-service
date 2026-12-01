import { randomUUID } from 'node:crypto';
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  StreamableFile,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  AttachmentDisposition,
  DownloadStem,
  FrameExtentMeters,
  IdDownloadStem,
  IsModelFileKey,
  ModelDownloadName,
  ParseModelFileName,
  PlanGridResolution,
  StepTimer,
} from '@app/common';
import {
  apiErrorCodes,
  modelBaseRole,
  modelFileContentTypes,
  modelPatterns,
  modelRecordPatterns,
  projectPatterns,
  serviceClients,
  terrainPatterns,
  type BuildGridPayload,
  type BuildGridResult,
  type BuildRoadsPayload,
  type BuildWaterwaysPayload,
  type GenerateModelPayload,
  type GenerateModelResult,
  type GenerationProgress,
  type ModelBundleKind,
  type ModelBundlePayload,
  type ModelBundleResult,
  type ModelFileFormat,
  type ModelIdPayload,
  type ModelRecord,
  type ProjectIdPayload,
  type ProjectModelsPayload,
  type PlateSpec,
  type ProjectView,
  type RoadLayerRef,
  type RouteFileRef,
  type SaveModelPayload,
  type WaterwayLayerRef,
} from '@app/contracts';
import { BuildingsGatewayService } from '../buildings/buildings-gateway.service.js';
import {
  GatewayFilesService,
  IsTimeout,
} from '../files/gateway-files.service.js';
import { PlateSpecOf } from '../plates/plate-spec.js';
import { CreateApiError } from '../rpc/rpc-error-mapper.js';
import { rpcTimeouts, SendRpc } from '../rpc/send-rpc.js';
import {
  GenerationRun,
  IdleGenerationProgress,
  type GenerationCall,
} from './generation-progress.js';

const minStepTimeoutMs = 1000;

/**
 * A generation in progress: the shared result and its checklist state.
 */
interface RunningGeneration {
  task: Promise<ModelRecord>;
  run: GenerationRun;
}

/**
 * Payload of `model.bundle` for a model: the download stem, its parts (named
 * like the 3MF parts; records without names use the member roles), the base
 * facts with the project's current base filament (null for models without a
 * base), the nameplate, and the model's stored files (R2 keys).
 */
function BundlePayload(
  model: ModelRecord,
  project: ProjectView,
  downloadStem: string,
  kind: ModelBundleKind,
  plate: PlateSpec | null,
): ModelBundlePayload {
  return {
    modelId: model.id,
    projectId: model.projectId,
    kind,
    downloadStem,
    parts: (model.parts ?? []).map((part) => ({
      role: part.role,
      name: part.name ?? (part.members ?? [part.role]).join(' + '),
      color: part.color,
    })),
    base: model.base
      ? {
          pocketFloorMm: model.base.pocketFloorMm,
          heightMm: model.base.heightMm,
          filament: project.palette.base,
        }
      : null,
    plate,
    files: model.files,
  };
}

/**
 * Gateway side of model generation and file downloads.
 */
@Injectable()
export class ModelsGatewayService {
  private readonly logger = new Logger(ModelsGatewayService.name);
  private readonly running = new Map<string, RunningGeneration>();

  constructor(
    @Inject(serviceClients.project) private readonly projectClient: ClientProxy,
    @Inject(serviceClients.terrain) private readonly terrainClient: ClientProxy,
    @Inject(serviceClients.model) private readonly modelClient: ClientProxy,
    private readonly buildingsGatewayService: BuildingsGatewayService,
    private readonly filesService: GatewayFilesService,
  ) {}

  /**
   * Generate a model for a project. A second request for the same project while
   * one is running gets the same result (double-click safe). The time of each
   * step is logged when the run ends, also when it fails.
   */
  Generate(projectId: string): Promise<ModelRecord> {
    const existing = this.running.get(projectId);

    if (existing) {
      return existing.task;
    }

    const timer = new StepTimer();
    const run = new GenerationRun();
    const task = this.RunGeneration(projectId, timer, run).finally(() => {
      this.running.delete(projectId);
      this.logger.log(`Generation of project ${projectId}: ${timer.Summary()}`);
    });

    this.running.set(projectId, { task, run });

    return task;
  }

  /**
   * Checklist of the generation running for a project (polled by the
   * frontend while its POST is pending). Not running once the run ended.
   */
  Progress(projectId: string): GenerationProgress {
    return (
      this.running.get(projectId)?.run.Snapshot() ?? IdleGenerationProgress()
    );
  }

  /**
   * Models of a project, newest first.
   */
  List(projectId: string): Promise<ModelRecord[]> {
    return SendRpc<ModelRecord[], ProjectModelsPayload>(
      this.projectClient,
      modelRecordPatterns.findByProject,
      { projectId },
    );
  }

  /**
   * Open a model file for download (`body.stl`, `model.3mf`, `parts.zip`,
   * `base.3mf`, `piece.stl`, `scene.glb`). Unknown names, files not in the
   * model record, or missing files give 404.
   * - The download is named after the project: `mytrophy-<project name>`
   *   (`DownloadStem`), with `mytrophy-<model id8>` as the ASCII fallback.
   * - `parts.zip` is built by model-service once per name and nameplate: its
   *   entries take the project name, and models with a `base.3mf`
   *   (nameplate N5 on) get the project's nameplate STLs when the text fits
   *   the model's shape and size.
   * - `scene.glb` is built at download (never in the record), for models
   *   with a `base.3mf` only: the base and the nameplate take the project's
   *   current filaments.
   */
  async OpenFile(modelId: string, fileName: string): Promise<StreamableFile> {
    const parsed = ParseModelFileName(fileName);

    if (!parsed) {
      throw this.FileNotFound(fileName);
    }

    const { role, format } = parsed;
    const model = await SendRpc<ModelRecord, ModelIdPayload>(
      this.projectClient,
      modelRecordPatterns.findById,
      { id: modelId },
    );

    // The files of an expired model are gone (generate again)
    if (model.status === 'expired') {
      throw CreateApiError(
        HttpStatus.GONE,
        apiErrorCodes.modelExpired,
        `The files of model ${modelId} have expired`,
      );
    }

    const project = await this.FindProject(model.projectId);
    const stem = DownloadStem(project.name, modelId);
    const disposition = AttachmentDisposition(
      ModelDownloadName(stem, role, format),
      ModelDownloadName(IdDownloadStem(modelId), role, format),
    );
    const hasNameplateFiles = model.files.some(
      (item) => item.role === modelBaseRole && item.format === '3mf',
    );
    const plate = hasNameplateFiles
      ? PlateSpecOf(project, model.stats.shape, model.stats.sizeMm)
      : null;

    if (role === 'scene') {
      if (!hasNameplateFiles || !model.base || !model.parts) {
        throw this.FileNotFound(fileName);
      }

      const built = await this.Bundle(
        BundlePayload(model, project, stem, 'glb', plate),
      );

      return this.StreamStored(model, built.path, format, disposition);
    }

    const file = model.files.find(
      (item) => item.role === role && item.format === format,
    );

    if (!file) {
      throw this.FileNotFound(fileName);
    }

    // The STL ZIP with entries named after the project (and the nameplate)
    if (role === 'parts') {
      const built = await this.Bundle(
        BundlePayload(model, project, stem, 'zip', plate),
      );

      return this.StreamStored(model, built.path, format, disposition);
    }

    return this.StreamStored(model, file.path, format, disposition);
  }

  /**
   * Ask model-service for a file built at download.
   */
  private Bundle(payload: ModelBundlePayload): Promise<ModelBundleResult> {
    return SendRpc<ModelBundleResult, ModelBundlePayload>(
      this.modelClient,
      modelPatterns.bundle,
      payload,
      rpcTimeouts.bundle,
    );
  }

  /**
   * A project view (palette and nameplate text).
   */
  private FindProject(projectId: string): Promise<ProjectView> {
    return SendRpc<ProjectView, ProjectIdPayload>(
      this.projectClient,
      projectPatterns.findById,
      { id: projectId },
    );
  }

  /**
   * Stream a file of the model from R2 as an attachment. The key must be a
   * file of this model (`Model/Current/` or `Model/History/`, see
   * `IsModelFileKey`); a missing object is 404 before any headers are sent.
   */
  private StreamStored(
    model: ModelRecord,
    key: string,
    format: ModelFileFormat,
    disposition: string,
  ): Promise<StreamableFile> {
    if (!IsModelFileKey(key, model.projectId, model.id)) {
      throw this.FileNotFound(key);
    }

    return this.filesService.Stream(key, {
      type: modelFileContentTypes[format],
      disposition,
    });
  }

  /**
   * Orchestration: project -> terrain grid (with the land-cover class grid),
   * route file, the waterway layer and (when on) the building and road
   * layers, in parallel -> mesh parts -> save record.
   * The map usually built the building layer already, so it comes from cache;
   * the roads and waterways come from the same Overpass answer, so a
   * generation makes at most one Overpass request.
   * All steps share one 300 s deadline. Generated files are removed if saving fails.
   * Each call is timed with `timer` (the parallel ones each on their own) and,
   * after the project read, tracked in `run` for the checklist.
   */
  private async RunGeneration(
    projectId: string,
    timer: StepTimer,
    run: GenerationRun,
  ): Promise<ModelRecord> {
    const deadline = Date.now() + rpcTimeouts.generate;
    const project = await timer.Measure(
      'project',
      SendRpc<ProjectView, ProjectIdPayload>(
        this.projectClient,
        projectPatterns.findById,
        { id: projectId },
      ),
    );

    /**
     * Time one call and track it in the checklist.
     */
    const Step = <T>(call: GenerationCall, work: Promise<T>): Promise<T> =>
      timer.Measure(call, run.Track(call, work));

    run.SetSteps(project);

    const resolution = PlanGridResolution({
      sizeMm: project.frame.sizeMm,
      sizeMeters: project.area.sizeMeters,
      cellMm: project.terrain.cellMm,
    });

    // The grid covers the outline's bounding box (not square for pentagon, hexagon, ellipse)
    const extent = FrameExtentMeters(
      project.frame.shape,
      project.area.sizeMeters,
    );
    const [grid, route, buildings, roads, waterways] = await Promise.all([
      Step(
        'grid',
        SendRpc<BuildGridResult, BuildGridPayload>(
          this.terrainClient,
          terrainPatterns.buildGrid,
          {
            centerLat: project.area.centerLat,
            centerLon: project.area.centerLon,
            widthMeters: extent.widthMeters,
            heightMeters: extent.heightMeters,
            cellMeters: resolution.cellMeters,
            // Water is always its own recessed region, so the class grid is always needed
            withLandCover: true,
          },
          this.Remaining(deadline),
        ),
      ),
      Step(
        'route',
        SendRpc<RouteFileRef, ProjectIdPayload>(
          this.projectClient,
          projectPatterns.exportRoute,
          { id: project.id },
          this.Remaining(deadline),
        ),
      ),
      project.buildings.enabled
        ? Step(
            'buildings',
            this.buildingsGatewayService.RequestLayer(
              project,
              this.Remaining(deadline),
            ),
          )
        : Promise.resolve(null),
      project.roads.enabled
        ? Step('roads', this.RequestRoads(project, this.Remaining(deadline)))
        : Promise.resolve(null),
      Step(
        'waterways',
        this.RequestWaterways(project, this.Remaining(deadline)),
      ),
    ]);
    const modelId = randomUUID();
    const generated = await Step(
      'model',
      SendRpc<GenerateModelResult, GenerateModelPayload>(
        this.modelClient,
        modelPatterns.generate,
        {
          modelId,
          project: {
            projectId: project.id,
            area: project.area,
            frame: project.frame,
            terrain: project.terrain,
            route: project.route,
            buildings: project.buildings,
            roads: project.roads,
            colors: project.colors,
            palette: project.palette,
          },
          grid,
          route,
          buildings,
          roads,
          waterways,
        },
        this.Remaining(deadline),
      ),
    );

    try {
      return await Step(
        'save',
        SendRpc<ModelRecord, SaveModelPayload>(
          this.projectClient,
          modelRecordPatterns.save,
          {
            id: modelId,
            projectId: project.id,
            configHash: project.configHash,
            files: generated.files,
            parts: generated.parts,
            base: generated.base,
            triangleCount: generated.triangleCount,
            stats: generated.stats,
          },
          this.Remaining(deadline),
        ),
      );
    } catch (error) {
      // The files in R2 (and their rows) belong to no record: delete them
      if (!IsTimeout(error)) {
        await Promise.all(
          generated.files.map((file) =>
            this.filesService.Remove({ fileId: file.fileId }),
          ),
        );
      }

      throw error;
    }
  }

  /**
   * Ask terrain-service for the road layer of a project's area. With
   * buildings on, it reads the roads from the buildings query.
   */
  private RequestRoads(
    project: ProjectView,
    timeoutMs: number,
  ): Promise<RoadLayerRef> {
    return SendRpc<RoadLayerRef, BuildRoadsPayload>(
      this.terrainClient,
      terrainPatterns.buildRoads,
      {
        centerLat: project.area.centerLat,
        centerLon: project.area.centerLon,
        sizeMeters: project.area.sizeMeters,
        shape: project.frame.shape,
        sizeMm: project.frame.sizeMm,
        withBuildings: project.buildings.enabled,
      },
      timeoutMs,
    );
  }

  /**
   * Ask terrain-service for the waterway layer (rivers, canals) of a
   * project's area. It reads them from the query the buildings or the roads
   * already use, else from a waterways-only query.
   */
  private RequestWaterways(
    project: ProjectView,
    timeoutMs: number,
  ): Promise<WaterwayLayerRef> {
    return SendRpc<WaterwayLayerRef, BuildWaterwaysPayload>(
      this.terrainClient,
      terrainPatterns.buildWaterways,
      {
        centerLat: project.area.centerLat,
        centerLon: project.area.centerLon,
        sizeMeters: project.area.sizeMeters,
        shape: project.frame.shape,
        sizeMm: project.frame.sizeMm,
        withBuildings: project.buildings.enabled,
        withRoads: project.roads.enabled,
      },
      timeoutMs,
    );
  }

  /**
   * Time left before the deadline, at least one second.
   */
  private Remaining(deadline: number): number {
    return Math.max(minStepTimeoutMs, deadline - Date.now());
  }

  /**
   * 404 for a model file.
   */
  private FileNotFound(fileName: string): HttpException {
    return CreateApiError(
      HttpStatus.NOT_FOUND,
      apiErrorCodes.notFound,
      `Model file ${fileName} not found`,
    );
  }
}

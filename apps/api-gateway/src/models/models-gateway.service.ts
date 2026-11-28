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
  FrameExtentMeters,
  ModelDownloadName,
  ParseModelFileName,
  PlanGridResolution,
  StepTimer,
  StorageService,
  storageAreas,
} from '@app/common';
import {
  apiErrorCodes,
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
  type ModelIdPayload,
  type ModelRecord,
  type ProjectIdPayload,
  type ProjectModelsPayload,
  type ProjectView,
  type RoadLayerRef,
  type RouteFileRef,
  type SaveModelPayload,
  type WaterwayLayerRef,
} from '@app/contracts';
import { BuildingsGatewayService } from '../buildings/buildings-gateway.service.js';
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
    private readonly storageService: StorageService,
    private readonly buildingsGatewayService: BuildingsGatewayService,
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
   * Open a generated file for download (`body.stl`, `model.3mf`, `parts.zip`).
   * Unknown names, files not in the model record, or missing files give 404.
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
    const file = model.files.find(
      (item) => item.role === role && item.format === format,
    );

    if (!file || !file.path.startsWith(`${storageAreas.models}/`)) {
      throw this.FileNotFound(fileName);
    }

    // Stat first so a missing file becomes 404 before any headers are sent
    const info = await this.storageService.Stat(file.path);

    if (!info) {
      throw this.FileNotFound(fileName);
    }

    return new StreamableFile(this.storageService.CreateReadStream(file.path), {
      type: modelFileContentTypes[format],
      disposition: `attachment; filename="${ModelDownloadName(modelId, role, format)}"`,
      length: info.bytes,
    });
  }

  /**
   * Orchestration: project -> terrain grid (with the land-cover class grid),
   * route file, the waterway layer and (when on) the building and road
   * layers, in parallel -> mesh parts -> save record.
   * The map usually built the building layer already, so it comes from cache;
   * the roads and waterways come from the same Overpass answer, so a
   * generation makes at most one Overpass request.
   * All steps share one 120 s deadline. Generated files are removed if saving fails.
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
      const timedOut =
        error instanceof HttpException &&
        error.getStatus() === HttpStatus.GATEWAY_TIMEOUT;

      if (!timedOut) {
        await this.storageService
          .RemoveDir(`${storageAreas.models}/${modelId}`)
          .catch((removeError) => {
            this.logger.error(`Could not remove model ${modelId}`, removeError);
          });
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

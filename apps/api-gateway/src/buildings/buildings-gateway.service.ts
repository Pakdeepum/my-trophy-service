import {
  HttpStatus,
  Inject,
  Injectable,
  StreamableFile,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { buildingLayerPathPattern, StorageService } from '@app/common';
import {
  apiErrorCodes,
  projectPatterns,
  serviceClients,
  terrainPatterns,
  type BuildBuildingsPayload,
  type BuildingLayerRef,
  type ProjectIdPayload,
  type ProjectView,
} from '@app/contracts';
import { CreateApiError } from '../rpc/rpc-error-mapper.js';
import { rpcTimeouts, SendRpc } from '../rpc/send-rpc.js';

const geoJsonContentType = 'application/geo+json';

/**
 * Gateway side of OSM building layers. terrain-service builds the layer file;
 * the gateway streams it, so the features never cross TCP.
 */
@Injectable()
export class BuildingsGatewayService {
  constructor(
    @Inject(serviceClients.project) private readonly projectClient: ClientProxy,
    @Inject(serviceClients.terrain) private readonly terrainClient: ClientProxy,
    private readonly storageService: StorageService,
  ) {}

  /**
   * Ask terrain-service for the building layer of a project's area.
   */
  RequestLayer(
    project: Pick<ProjectView, 'area' | 'frame'>,
    timeoutMs: number = rpcTimeouts.buildings,
  ): Promise<BuildingLayerRef> {
    return SendRpc<BuildingLayerRef, BuildBuildingsPayload>(
      this.terrainClient,
      terrainPatterns.buildBuildings,
      {
        centerLat: project.area.centerLat,
        centerLon: project.area.centerLon,
        sizeMeters: project.area.sizeMeters,
        shape: project.frame.shape,
        sizeMm: project.frame.sizeMm,
      },
      timeoutMs,
    );
  }

  /**
   * Open the building layer of a project as GeoJSON. Builds it first when needed.
   * A bad path from upstream is 502; a missing file is 404.
   */
  async OpenLayer(projectId: string): Promise<StreamableFile> {
    const project = await SendRpc<ProjectView, ProjectIdPayload>(
      this.projectClient,
      projectPatterns.findById,
      { id: projectId },
    );
    const ref = await this.RequestLayer(project);

    if (!buildingLayerPathPattern.test(ref.path)) {
      throw CreateApiError(
        HttpStatus.BAD_GATEWAY,
        apiErrorCodes.upstream,
        'terrain-service returned an invalid building layer path',
      );
    }

    // Stat first so a missing file becomes 404 before any headers are sent
    const info = await this.storageService.Stat(ref.path);

    if (!info) {
      throw CreateApiError(
        HttpStatus.NOT_FOUND,
        apiErrorCodes.notFound,
        'Building layer not found',
      );
    }

    return new StreamableFile(this.storageService.CreateReadStream(ref.path), {
      type: geoJsonContentType,
      length: info.bytes,
    });
  }
}

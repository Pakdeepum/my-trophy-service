import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { StorageService } from '@app/common';
import {
  projectPatterns,
  serviceClients,
  type CreateProjectPayload,
  type ProjectIdPayload,
  type ProjectView,
  type RouteFeature,
  type UpdateProjectPayload,
} from '@app/contracts';
import { rpcTimeouts, SendRpc } from '../rpc/send-rpc.js';
import type { CreateProjectDto } from './dto/create-project.dto.js';
import type { UpdateProjectDto } from './dto/update-project.dto.js';

const maxOriginalNameLength = 255;

/**
 * Client file name without any folder part, cut to a safe length.
 */
function SafeOriginalName(originalName: string): string {
  const baseName = originalName.split(/[\\/]/).pop() ?? '';

  return baseName.slice(0, maxOriginalNameLength);
}

/**
 * Gateway side of the project flows. Saves uploads to storage and forwards
 * only paths and ids to project-service.
 */
@Injectable()
export class ProjectsGatewayService {
  private readonly logger = new Logger(ProjectsGatewayService.name);

  constructor(
    @Inject(serviceClients.project) private readonly projectClient: ClientProxy,
    private readonly storageService: StorageService,
  ) {}

  /**
   * Save the GPX file, then ask project-service to create the project.
   * Removes the saved file when creation fails (except on timeout, because
   * project-service may still finish and reference the file).
   */
  async CreateProject(
    file: Express.Multer.File,
    dto: CreateProjectDto,
  ): Promise<ProjectView> {
    const saved = await this.storageService.SaveGpx(file.buffer);
    const payload: CreateProjectPayload = {
      name: dto.name || undefined,
      originalName: SafeOriginalName(file.originalname),
      storedPath: saved.relativePath,
      bytes: saved.bytes,
    };

    try {
      return await SendRpc<ProjectView>(
        this.projectClient,
        projectPatterns.create,
        payload,
        rpcTimeouts.upload,
      );
    } catch (error) {
      const timedOut =
        error instanceof HttpException &&
        error.getStatus() === HttpStatus.GATEWAY_TIMEOUT;

      if (!timedOut) {
        await this.storageService
          .Remove(saved.relativePath)
          .catch((removeError) => {
            this.logger.error(
              `Could not remove ${saved.relativePath}`,
              removeError,
            );
          });
      }

      throw error;
    }
  }

  /**
   * List all projects.
   */
  ListProjects(): Promise<ProjectView[]> {
    return SendRpc<ProjectView[]>(
      this.projectClient,
      projectPatterns.findAll,
      {},
    );
  }

  /**
   * Get one project.
   */
  GetProject(id: string): Promise<ProjectView> {
    return SendRpc<ProjectView, ProjectIdPayload>(
      this.projectClient,
      projectPatterns.findById,
      { id },
    );
  }

  /**
   * Change project settings. Sends a plain JSON copy of the validated DTO.
   */
  UpdateProject(id: string, dto: UpdateProjectDto): Promise<ProjectView> {
    const changes = JSON.parse(
      JSON.stringify(dto),
    ) as UpdateProjectPayload['changes'];

    return SendRpc<ProjectView, UpdateProjectPayload>(
      this.projectClient,
      projectPatterns.update,
      { id, changes },
    );
  }

  /**
   * Get the route of a project as GeoJSON.
   */
  GetRoute(id: string): Promise<RouteFeature> {
    return SendRpc<RouteFeature, ProjectIdPayload>(
      this.projectClient,
      projectPatterns.getRoute,
      { id },
    );
  }
}

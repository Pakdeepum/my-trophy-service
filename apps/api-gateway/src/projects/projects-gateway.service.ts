import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  projectPatterns,
  serviceClients,
  type CreateProjectPayload,
  type ProjectIdPayload,
  type ProjectView,
  type RouteFeature,
  type UpdateProjectPayload,
} from '@app/contracts';
import {
  GatewayFilesService,
  IsTimeout,
} from '../files/gateway-files.service.js';
import { rpcTimeouts, SendRpc } from '../rpc/send-rpc.js';
import type { CreateProjectDto } from './dto/create-project.dto.js';
import type { UpdateProjectDto } from './dto/update-project.dto.js';

const maxOriginalNameLength = 255;

// docs_type of an uploaded GPX file (docs/database-spec.md 3.1)
const gpxDocsType = 'GPX';
const gpxContentType = 'application/gpx+xml';

/**
 * Client file name without any folder part, cut to a safe length.
 */
function SafeOriginalName(originalName: string): string {
  const baseName = originalName.split(/[\\/]/).pop() ?? '';

  return baseName.slice(0, maxOriginalNameLength);
}

/**
 * Gateway side of the project flows. Uploads GPX files to R2 (registered
 * through file-service) and forwards only ids to project-service.
 */
@Injectable()
export class ProjectsGatewayService {
  constructor(
    @Inject(serviceClients.project) private readonly projectClient: ClientProxy,
    private readonly filesService: GatewayFilesService,
  ) {}

  /**
   * Pick the new project's id, upload the GPX file under it
   * (`Model/Current/<projectId>/<uuid>.gpx`), then ask project-service to
   * create the project. Deletes the upload when creation fails (except on
   * timeout, because project-service may still finish and reference it).
   */
  async CreateProject(
    file: Express.Multer.File,
    dto: CreateProjectDto,
  ): Promise<ProjectView> {
    const projectId = randomUUID();
    const registered = await this.filesService.Upload({
      docsTypeCode: gpxDocsType,
      vars: { projectId },
      fileName: `${randomUUID()}.gpx`,
      contentType: gpxContentType,
      body: file.buffer,
      originalName: SafeOriginalName(file.originalname),
    });
    const payload: CreateProjectPayload = {
      projectId,
      fileId: registered.id,
      name: dto.name || undefined,
    };

    try {
      return await SendRpc<ProjectView>(
        this.projectClient,
        projectPatterns.create,
        payload,
        rpcTimeouts.upload,
      );
    } catch (error) {
      if (!IsTimeout(error)) {
        await this.filesService.Remove({ fileId: registered.id });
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

import { Controller } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  projectPatterns,
  type CreateProjectPayload,
  type ProjectIdPayload,
  type ProjectView,
  type RouteFeature,
  type RouteFileRef,
  type UpdateProjectPayload,
} from '@app/contracts';
import { ProjectsService } from './projects.service.js';

/**
 * TCP handlers for projects.
 */
@Controller()
export class ProjectsController {
  constructor(private readonly projectsService: ProjectsService) {}

  /**
   * Create a project from a stored GPX file.
   */
  @MessagePattern(projectPatterns.create)
  Create(@Payload() payload: CreateProjectPayload): Promise<ProjectView> {
    return this.projectsService.CreateFromGpx(payload);
  }

  /**
   * List all projects.
   */
  @MessagePattern(projectPatterns.findAll)
  FindAll(): Promise<ProjectView[]> {
    return this.projectsService.FindAll();
  }

  /**
   * Get one project.
   */
  @MessagePattern(projectPatterns.findById)
  FindById(@Payload() payload: ProjectIdPayload): Promise<ProjectView> {
    return this.projectsService.FindById(payload);
  }

  /**
   * Change frame, padding, exaggeration or route width.
   */
  @MessagePattern(projectPatterns.update)
  Update(@Payload() payload: UpdateProjectPayload): Promise<ProjectView> {
    return this.projectsService.Update(payload);
  }

  /**
   * Write the route points to storage for model-service and return the path.
   */
  @MessagePattern(projectPatterns.exportRoute)
  ExportRoute(@Payload() payload: ProjectIdPayload): Promise<RouteFileRef> {
    return this.projectsService.ExportRoute(payload);
  }

  /**
   * Get the route of a project as GeoJSON.
   */
  @MessagePattern(projectPatterns.getRoute)
  GetRoute(@Payload() payload: ProjectIdPayload): Promise<RouteFeature> {
    return this.projectsService.GetRoute(payload);
  }
}

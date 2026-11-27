import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseFilePipe,
  ParseUUIDPipe,
  Patch,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  apiErrorCodes,
  gpxUpload,
  type ProjectView,
  type RouteFeature,
} from '@app/contracts';
import { CreateProjectDto } from './dto/create-project.dto.js';
import { UpdateProjectDto } from './dto/update-project.dto.js';
import { GpxFileValidator } from './gpx-file.validator.js';
import { ProjectsGatewayService } from './projects-gateway.service.js';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/**
 * REST endpoints for projects under `/api/projects`.
 */
@Controller('projects')
export class ProjectsController {
  constructor(
    private readonly projectsGatewayService: ProjectsGatewayService,
  ) {}

  /**
   * POST /api/projects: multipart `gpx` file plus optional `name`.
   * Oversize files get 413 from multer. `defParamCharset: 'utf8'` keeps Thai file names intact.
   */
  @Post()
  @UseInterceptors(
    FileInterceptor(gpxUpload.fieldName, {
      limits: { fileSize: gpxUpload.maxBytes, files: 1, fields: 5 },
      defParamCharset: 'utf8',
    }),
  )
  Create(
    @UploadedFile(
      new ParseFilePipe({
        validators: [new GpxFileValidator({})],
        exceptionFactory: (message: string) =>
          new BadRequestException({
            statusCode: 400,
            code: apiErrorCodes.invalidFile,
            message,
          }),
      }),
    )
    file: Express.Multer.File,
    @Body() dto: CreateProjectDto,
  ): Promise<ProjectView> {
    return this.projectsGatewayService.CreateProject(file, dto);
  }

  /**
   * GET /api/projects: all projects, newest first.
   */
  @Get()
  List(): Promise<ProjectView[]> {
    return this.projectsGatewayService.ListProjects();
  }

  /**
   * GET /api/projects/:id
   */
  @Get(':id')
  Get(@Param('id', uuidPipe) id: string): Promise<ProjectView> {
    return this.projectsGatewayService.GetProject(id);
  }

  /**
   * PATCH /api/projects/:id: change frame shape/size, padding or exaggeration.
   */
  @Patch(':id')
  Update(
    @Param('id', uuidPipe) id: string,
    @Body() dto: UpdateProjectDto,
  ): Promise<ProjectView> {
    return this.projectsGatewayService.UpdateProject(id, dto);
  }

  /**
   * GET /api/projects/:id/route: route as a GeoJSON Feature.
   */
  @Get(':id/route')
  GetRoute(@Param('id', uuidPipe) id: string): Promise<RouteFeature> {
    return this.projectsGatewayService.GetRoute(id);
  }
}

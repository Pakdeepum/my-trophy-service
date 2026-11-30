import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  StreamableFile,
} from '@nestjs/common';
import type { GenerationProgress, ModelRecord } from '@app/contracts';
import { ModelsGatewayService } from './models-gateway.service.js';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/**
 * REST endpoints for model generation and downloads.
 */
@Controller()
export class ModelsController {
  constructor(private readonly modelsGatewayService: ModelsGatewayService) {}

  /**
   * POST /api/projects/:id/models: generate synchronously (up to 300 s).
   */
  @Post('projects/:id/models')
  Generate(@Param('id', uuidPipe) id: string): Promise<ModelRecord> {
    return this.modelsGatewayService.Generate(id);
  }

  /**
   * GET /api/projects/:id/models/progress: checklist of the running
   * generation (`running: false` when none runs).
   */
  @Get('projects/:id/models/progress')
  Progress(@Param('id', uuidPipe) id: string): GenerationProgress {
    return this.modelsGatewayService.Progress(id);
  }

  /**
   * GET /api/projects/:id/models: models of a project, newest first.
   */
  @Get('projects/:id/models')
  List(@Param('id', uuidPipe) id: string): Promise<ModelRecord[]> {
    return this.modelsGatewayService.List(id);
  }

  /**
   * GET /api/models/:id/files/:fileName (body.stl, route.stl, model.3mf,
   * parts.zip, base.3mf, piece.stl, scene.glb): download a file. The ZIP of
   * newer models carries the project's nameplate; the GLB is built at
   * download.
   */
  @Get('models/:id/files/:fileName')
  GetFile(
    @Param('id', uuidPipe) id: string,
    @Param('fileName') fileName: string,
  ): Promise<StreamableFile> {
    return this.modelsGatewayService.OpenFile(id, fileName);
  }
}

import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  StreamableFile,
} from '@nestjs/common';
import { PlatesGatewayService } from './plates-gateway.service.js';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/**
 * REST endpoint for the nameplate files of a project.
 */
@Controller()
export class PlatesController {
  constructor(private readonly platesGatewayService: PlatesGatewayService) {}

  /**
   * GET /api/projects/:id/plate/:fileName (plate.3mf, plate.stl,
   * plate-board.stl, plate-text.stl): download a nameplate file of the
   * project's current text.
   */
  @Get('projects/:id/plate/:fileName')
  GetFile(
    @Param('id', uuidPipe) id: string,
    @Param('fileName') fileName: string,
  ): Promise<StreamableFile> {
    return this.platesGatewayService.OpenFile(id, fileName);
  }
}

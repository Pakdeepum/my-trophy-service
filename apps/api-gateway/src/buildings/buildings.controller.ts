import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  StreamableFile,
} from '@nestjs/common';
import { BuildingsGatewayService } from './buildings-gateway.service.js';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/**
 * REST endpoint for the OSM building layer of a project.
 */
@Controller()
export class BuildingsController {
  constructor(
    private readonly buildingsGatewayService: BuildingsGatewayService,
  ) {}

  /**
   * GET /api/projects/:id/buildings: printable buildings of the project area as
   * a GeoJSON FeatureCollection (the same file model-service extrudes).
   */
  @Get('projects/:id/buildings')
  GetBuildings(@Param('id', uuidPipe) id: string): Promise<StreamableFile> {
    return this.buildingsGatewayService.OpenLayer(id);
  }
}

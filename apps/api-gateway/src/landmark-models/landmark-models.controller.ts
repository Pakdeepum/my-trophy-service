import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseFilePipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  apiErrorCodes,
  landmarkModelUpload,
  type LandmarkModelRecord,
  type PlaceSearchResult,
} from '@app/contracts';
import {
  BuildingsNearQueryDto,
  LandmarkModelFieldsDto,
  PlaceSearchQueryDto,
} from './dto/landmark-model-fields.dto.js';
import { LandmarkModelsGatewayService } from './landmark-models-gateway.service.js';
import { StlFileValidator } from './stl-file.validator.js';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

// Oversize files get 413 from multer; `defParamCharset` keeps Thai names
const stlInterceptor = FileInterceptor(landmarkModelUpload.fieldName, {
  limits: { fileSize: landmarkModelUpload.maxBytes, files: 1, fields: 10 },
  defParamCharset: 'utf8',
});

/**
 * Check of an uploaded STL (extension, not empty), with the INVALID_FILE body.
 */
function StlFilePipe(fileIsRequired: boolean): ParseFilePipe {
  return new ParseFilePipe({
    fileIsRequired,
    validators: [new StlFileValidator({})],
    exceptionFactory: (message: string) =>
      new BadRequestException({
        statusCode: 400,
        code: apiErrorCodes.invalidFile,
        message,
      }),
  });
}

/**
 * REST endpoints for landmark models under `/api/landmark-models`.
 */
@Controller('landmark-models')
export class LandmarkModelsController {
  constructor(
    private readonly landmarkModelsGatewayService: LandmarkModelsGatewayService,
  ) {}

  /**
   * GET /api/landmark-models: every landmark model, newest first.
   */
  @Get()
  List(): Promise<LandmarkModelRecord[]> {
    return this.landmarkModelsGatewayService.List();
  }

  /**
   * GET /api/landmark-models/places?q=&lang=: Wikidata places for a name
   * or a QID.
   */
  @Get('places')
  SearchPlaces(
    @Query() query: PlaceSearchQueryDto,
  ): Promise<PlaceSearchResult[]> {
    return this.landmarkModelsGatewayService.SearchPlaces(
      query.q,
      query.lang ?? 'th',
    );
  }

  /**
   * GET /api/landmark-models/buildings?lon=&lat=: OSM buildings near a
   * point as GeoJSON.
   */
  @Get('buildings')
  BuildingsNear(
    @Query() query: BuildingsNearQueryDto,
  ): Promise<StreamableFile> {
    return this.landmarkModelsGatewayService.OpenBuildingsNear(
      query.lon,
      query.lat,
    );
  }

  /**
   * GET /api/landmark-models/:id
   */
  @Get(':id')
  Get(@Param('id', uuidPipe) id: string): Promise<LandmarkModelRecord> {
    return this.landmarkModelsGatewayService.Get(id);
  }

  /**
   * GET /api/landmark-models/:id/file: the STL of a landmark model.
   */
  @Get(':id/file')
  GetFile(@Param('id', uuidPipe) id: string): Promise<StreamableFile> {
    return this.landmarkModelsGatewayService.OpenFile(id);
  }

  /**
   * POST /api/landmark-models: multipart `stl` file plus the fields.
   */
  @Post()
  @UseInterceptors(stlInterceptor)
  Create(
    @UploadedFile(StlFilePipe(true)) file: Express.Multer.File,
    @Body() dto: LandmarkModelFieldsDto,
  ): Promise<LandmarkModelRecord> {
    return this.landmarkModelsGatewayService.Create(file, dto);
  }

  /**
   * PATCH /api/landmark-models/:id: multipart fields, and an optional new
   * `stl` file.
   */
  @Patch(':id')
  @UseInterceptors(stlInterceptor)
  Update(
    @Param('id', uuidPipe) id: string,
    @UploadedFile(StlFilePipe(false)) file: Express.Multer.File | undefined,
    @Body() dto: LandmarkModelFieldsDto,
  ): Promise<LandmarkModelRecord> {
    return this.landmarkModelsGatewayService.Update(id, file, dto);
  }

  /**
   * DELETE /api/landmark-models/:id: the record and its file. Returns the
   * deleted record.
   */
  @Delete(':id')
  Delete(@Param('id', uuidPipe) id: string): Promise<LandmarkModelRecord> {
    return this.landmarkModelsGatewayService.Delete(id);
  }
}

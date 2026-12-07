import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, StreamableFile } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  landmarkModelPathPattern,
  nearbyBuildingsPathPattern,
  StorageService,
} from '@app/common';
import {
  apiErrorCodes,
  landmarkModelPatterns,
  modelPatterns,
  serviceClients,
  terrainPatterns,
  type BuildingsNearPayload,
  type CreateLandmarkModelPayload,
  type InspectLandmarkModelPayload,
  type LandmarkModelFields,
  type LandmarkModelFile,
  type LandmarkModelIdPayload,
  type LandmarkModelInspection,
  type LandmarkModelRecord,
  type NearbyBuildingsRef,
  type PlaceSearchLanguage,
  type PlaceSearchResult,
  type SearchPlacesPayload,
  type UpdateLandmarkModelPayload,
} from '@app/contracts';
import {
  GatewayFilesService,
  IsTimeout,
} from '../files/gateway-files.service.js';
import { CreateApiError } from '../rpc/rpc-error-mapper.js';
import { rpcTimeouts, SendRpc } from '../rpc/send-rpc.js';
import type { LandmarkModelFieldsDto } from './dto/landmark-model-fields.dto.js';

const maxOriginalNameLength = 255;
const stlContentType = 'model/stl';
const geoJsonContentType = 'application/geo+json';

// docs_type of an uploaded landmark model (docs/database-spec.md 3.1)
const landmarkDocsType = 'LANDMARK_STL';

/**
 * Client file name without any folder part, cut to a safe length.
 */
function SafeOriginalName(originalName: string): string {
  const baseName = originalName.split(/[\\/]/).pop() ?? '';

  return baseName.slice(0, maxOriginalNameLength);
}

/**
 * The model fields sent in a form. Unsent fields stay out; an empty
 * `wikidata` or `osmId` becomes null (no QID; a model on a point, no
 * building); `lon` and `lat` become the point only together.
 */
function FieldsOf(dto: LandmarkModelFieldsDto): Partial<LandmarkModelFields> {
  const fields: Partial<LandmarkModelFields> = {};

  if (dto.name !== undefined) {
    fields.name = dto.name;
  }

  if (dto.wikidata !== undefined) {
    fields.wikidata = dto.wikidata === '' ? null : dto.wikidata;
  }

  if (dto.osmId !== undefined) {
    fields.osmId = dto.osmId === '' ? null : dto.osmId;
  }

  if (dto.lon !== undefined && dto.lat !== undefined) {
    fields.point = [dto.lon, dto.lat];
  }

  if (dto.rotationDeg !== undefined) {
    fields.rotationDeg = dto.rotationDeg;
  }

  return fields;
}

/**
 * Gateway side of the landmark models: uploads an STL to R2 and registers
 * it (file-service), has model-service check it and project-service store
 * the record; streams the STL (R2) and the nearby buildings (local cache);
 * forwards the place search.
 */
@Injectable()
export class LandmarkModelsGatewayService {
  constructor(
    @Inject(serviceClients.project) private readonly projectClient: ClientProxy,
    @Inject(serviceClients.terrain) private readonly terrainClient: ClientProxy,
    @Inject(serviceClients.model) private readonly modelClient: ClientProxy,
    private readonly storageService: StorageService,
    private readonly filesService: GatewayFilesService,
  ) {}

  /**
   * Every landmark model, newest first.
   */
  List(): Promise<LandmarkModelRecord[]> {
    return SendRpc<LandmarkModelRecord[]>(
      this.projectClient,
      landmarkModelPatterns.findAll,
      {},
    );
  }

  /**
   * One landmark model.
   */
  Get(id: string): Promise<LandmarkModelRecord> {
    return SendRpc<LandmarkModelRecord, LandmarkModelIdPayload>(
      this.projectClient,
      landmarkModelPatterns.findById,
      { id },
    );
  }

  /**
   * Save the STL, check it, then create the record. The saved file is
   * removed when a step fails (except a timeout of the create call).
   */
  async Create(
    file: Express.Multer.File,
    dto: LandmarkModelFieldsDto,
  ): Promise<LandmarkModelRecord> {
    const fields = FieldsOf(dto);

    return this.WithSavedFile(file, (stored) =>
      SendRpc<LandmarkModelRecord, CreateLandmarkModelPayload>(
        this.projectClient,
        landmarkModelPatterns.create,
        {
          wikidata: null,
          ...fields,
          file: stored,
        } as CreateLandmarkModelPayload,
        rpcTimeouts.upload,
      ),
    );
  }

  /**
   * Change the fields of a landmark model and, when a file is sent, its STL
   * (saved and checked first; project-service removes the old file).
   */
  async Update(
    id: string,
    file: Express.Multer.File | undefined,
    dto: LandmarkModelFieldsDto,
  ): Promise<LandmarkModelRecord> {
    const changes = FieldsOf(dto);
    const Send = (stored?: LandmarkModelFile) =>
      SendRpc<LandmarkModelRecord, UpdateLandmarkModelPayload>(
        this.projectClient,
        landmarkModelPatterns.update,
        { id, changes, ...(stored ? { file: stored } : {}) },
        rpcTimeouts.upload,
      );

    return file ? this.WithSavedFile(file, Send) : Send();
  }

  /**
   * Delete a landmark model and its file.
   */
  Delete(id: string): Promise<LandmarkModelRecord> {
    return SendRpc<LandmarkModelRecord, LandmarkModelIdPayload>(
      this.projectClient,
      landmarkModelPatterns.delete,
      { id },
    );
  }

  /**
   * Open the STL of a landmark model from R2 (for the preview).
   */
  async OpenFile(id: string): Promise<StreamableFile> {
    const record = await this.Get(id);

    if (!landmarkModelPathPattern.test(record.file.storedPath)) {
      throw CreateApiError(
        HttpStatus.BAD_GATEWAY,
        apiErrorCodes.upstream,
        'project-service returned an invalid landmark model path',
      );
    }

    return this.filesService.Stream(record.file.storedPath, {
      type: stlContentType,
    });
  }

  /**
   * Wikidata places for a name or a QID.
   */
  SearchPlaces(
    query: string,
    language: PlaceSearchLanguage,
  ): Promise<PlaceSearchResult[]> {
    return SendRpc<PlaceSearchResult[], SearchPlacesPayload>(
      this.terrainClient,
      terrainPatterns.searchPlaces,
      { query, language },
      rpcTimeouts.placeSearch,
    );
  }

  /**
   * Open the OSM buildings near a point as GeoJSON (can take a while the
   * first time, while terrain-service asks Overpass).
   */
  async OpenBuildingsNear(lon: number, lat: number): Promise<StreamableFile> {
    const ref = await SendRpc<NearbyBuildingsRef, BuildingsNearPayload>(
      this.terrainClient,
      terrainPatterns.buildingsNear,
      { point: [lon, lat] },
      rpcTimeouts.buildings,
    );

    if (!nearbyBuildingsPathPattern.test(ref.path)) {
      throw CreateApiError(
        HttpStatus.BAD_GATEWAY,
        apiErrorCodes.upstream,
        'terrain-service returned an invalid nearby buildings path',
      );
    }

    return this.Stream(ref.path, geoJsonContentType);
  }

  /**
   * Upload an STL to R2 under a new random name and register it
   * (file-service checks the size limit), have model-service check it, then
   * run the store step with the file facts. Deletes the upload when a step
   * fails, except when the store step timed out (project-service may still
   * save the record).
   */
  private async WithSavedFile(
    file: Express.Multer.File,
    Store: (stored: LandmarkModelFile) => Promise<LandmarkModelRecord>,
  ): Promise<LandmarkModelRecord> {
    const originalName = SafeOriginalName(file.originalname);
    const registered = await this.filesService.Upload({
      docsTypeCode: landmarkDocsType,
      vars: {},
      fileName: `${randomUUID()}.stl`,
      contentType: stlContentType,
      body: file.buffer,
      originalName,
    });
    let inspection: LandmarkModelInspection;

    try {
      inspection = await SendRpc<
        LandmarkModelInspection,
        InspectLandmarkModelPayload
      >(
        this.modelClient,
        modelPatterns.inspectLandmark,
        { path: registered.key },
        rpcTimeouts.upload,
      );
    } catch (error) {
      await this.filesService.Remove({ fileId: registered.id });
      throw error;
    }

    try {
      return await Store({
        storedPath: registered.key,
        originalName,
        bytes: registered.bytes,
        triangleCount: inspection.triangleCount,
        sizeUnits: inspection.sizeUnits,
      });
    } catch (error) {
      if (!IsTimeout(error)) {
        await this.filesService.Remove({ fileId: registered.id });
      }

      throw error;
    }
  }

  /**
   * Stream a stored file. A missing file is 404 before any headers are sent.
   */
  private async Stream(path: string, type: string): Promise<StreamableFile> {
    const info = await this.storageService.Stat(path);

    if (!info) {
      throw CreateApiError(
        HttpStatus.NOT_FOUND,
        apiErrorCodes.notFound,
        'File not found',
      );
    }

    return new StreamableFile(this.storageService.CreateReadStream(path), {
      type,
      length: info.bytes,
    });
  }
}

import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  StreamableFile,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import {
  AttachmentDisposition,
  DownloadStem,
  IdDownloadStem,
  ParsePlateFileName,
  PlateDownloadName,
  StorageService,
  storageAreas,
} from '@app/common';
import {
  apiErrorCodes,
  modelFileContentTypes,
  modelPatterns,
  projectPatterns,
  serviceClients,
  type BuildPlatePayload,
  type BuildPlateResult,
  type ProjectIdPayload,
  type ProjectView,
} from '@app/contracts';
import { CreateApiError } from '../rpc/rpc-error-mapper.js';
import { rpcTimeouts, SendRpc } from '../rpc/send-rpc.js';
import { PlateSpecOf } from './plate-spec.js';

/**
 * Gateway side of the nameplate downloads.
 */
@Injectable()
export class PlatesGatewayService {
  constructor(
    @Inject(serviceClients.project) private readonly projectClient: ClientProxy,
    @Inject(serviceClients.model) private readonly modelClient: ClientProxy,
    private readonly storageService: StorageService,
  ) {}

  /**
   * Open a nameplate file of a project's current text, shape, size and
   * colors (`plate.3mf`, `plate.stl`, `plate-board.stl`, `plate-text.stl`).
   * model-service builds the files once per text and colors. The download
   * is named `mytrophy-<project name>-<file>`. 404 for an unknown name, a
   * project without text, or text that no longer fits.
   */
  async OpenFile(projectId: string, fileName: string): Promise<StreamableFile> {
    const name = ParsePlateFileName(fileName);

    if (!name) {
      throw this.NotFound(`Plate file ${fileName} not found`);
    }

    const project = await SendRpc<ProjectView, ProjectIdPayload>(
      this.projectClient,
      projectPatterns.findById,
      { id: projectId },
    );
    const plate = PlateSpecOf(
      project,
      project.frame.shape,
      project.frame.sizeMm,
    );

    if (!plate) {
      throw this.NotFound(`Project ${projectId} has no printable nameplate`);
    }

    const built = await SendRpc<BuildPlateResult, BuildPlatePayload>(
      this.modelClient,
      modelPatterns.buildPlate,
      { projectId, plate },
      rpcTimeouts.bundle,
    );
    const path = built.files[name];

    if (
      typeof path !== 'string' ||
      !path.startsWith(`${storageAreas.plates}/${projectId}/`)
    ) {
      throw CreateApiError(
        HttpStatus.BAD_GATEWAY,
        apiErrorCodes.modelFailed,
        'Unexpected plate file path',
      );
    }

    const info = await this.storageService.Stat(path);

    if (!info) {
      throw this.NotFound(`Plate file ${fileName} not found`);
    }

    return new StreamableFile(this.storageService.CreateReadStream(path), {
      type: modelFileContentTypes[name.endsWith('.3mf') ? '3mf' : 'stl'],
      disposition: AttachmentDisposition(
        PlateDownloadName(DownloadStem(project.name, projectId), name),
        PlateDownloadName(IdDownloadStem(projectId), name),
      ),
      length: info.bytes,
    });
  }

  /**
   * 404 for a nameplate file.
   */
  private NotFound(message: string): HttpException {
    return CreateApiError(
      HttpStatus.NOT_FOUND,
      apiErrorCodes.notFound,
      message,
    );
  }
}

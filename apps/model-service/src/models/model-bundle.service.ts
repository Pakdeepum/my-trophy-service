import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  CallObjectStorage,
  CreateRpcError,
  FilamentLabel,
  IdDownloadStem,
  IsModelFileCombo,
  IsModelFileKey,
  ModelDownloadName,
  ModelFolderOf,
  ObjectStorageService,
} from '@app/common';
import {
  apiErrorCodes,
  modelBaseRole,
  modelBundleKinds,
  modelFileContentTypes,
  modelPartRoles,
  type BundlePart,
  type Filament,
  type ModelBundlePayload,
  type ModelBundleResult,
  type ModelFile,
  type ModelFileFormat,
  type ModelFileRole,
} from '@app/contracts';
import { EncodeGlb, type GlbMesh } from '../export/glb-writer.js';
import { ParseBinaryStlIndexed } from '../export/stl-writer.js';
import { AppendZipEntries, RenameZipEntries } from '../export/zip-append.js';
import {
  IsPlateSpec,
  IsUuidV4,
  PlateFilesService,
  PlatePartName,
  PlateTextPartName,
} from '../plate/plate-files.service.js';

/**
 * Version of the files built at download. Raise it when their layout
 * changes, so cached files are built again.
 */
const bundleVersion = 1;

const hexColorPattern = /^#[0-9a-f]{6}$/i;
const maxPartNameChars = 300;

// `mytrophy-` plus at most 150 bytes of project name
const maxDownloadStemBytes = 159;

/**
 * True for the parts list of a bundle: known, unique part roles, each with a
 * name and a hex color. It may be empty (a ZIP does not use it).
 */
function IsBundleParts(value: unknown): value is BundlePart[] {
  if (!Array.isArray(value)) {
    return false;
  }

  const parts = value as Partial<BundlePart>[];
  const roles: readonly unknown[] = modelPartRoles;

  return (
    new Set(parts.map((part) => part?.role)).size === parts.length &&
    parts.every(
      (part) =>
        roles.includes(part?.role) &&
        typeof part.name === 'string' &&
        part.name.length > 0 &&
        part.name.length <= maxPartNameChars &&
        typeof part.color === 'string' &&
        hexColorPattern.test(part.color),
    )
  );
}

/**
 * True for a download stem as `DownloadStem` makes it: `mytrophy-` and at
 * most 150 bytes of name, nothing a file name cannot hold, no space.
 */
function IsDownloadStem(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.startsWith('mytrophy-') &&
    value.length > 'mytrophy-'.length &&
    new TextEncoder().encode(value).byteLength <= maxDownloadStemBytes &&
    !Array.from(value).some(
      (character) =>
        (character.codePointAt(0) ?? 0) < 0x20 ||
        character === '\u007f' ||
        '\\/:*?"<>|'.includes(character) ||
        /\s/u.test(character),
    )
  );
}

/**
 * True for a positive finite number.
 */
function IsPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * Short hash of a JSON value (cache keys of built files).
 */
function ShortHash(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(value))
    .digest('hex')
    .slice(0, 16);
}

/**
 * True for the stored files of a bundle payload: files of this model (R2
 * keys of `IsModelFileKey`, allowed role and format pairs), all in one
 * folder.
 */
function IsBundleFiles(
  value: unknown,
  projectId: string,
  modelId: string,
): value is ModelFile[] {
  if (!Array.isArray(value) || value.length === 0) {
    return false;
  }

  const files = value as Partial<ModelFile>[];

  return (
    files.every(
      (file) =>
        IsModelFileCombo(file?.role, file?.format) &&
        IsModelFileKey(file.path, projectId, modelId),
    ) && ModelFolderOf(files.map((file) => file.path as string)) !== null
  );
}

/**
 * Builds the model files made at download (`model.bundle`) and keeps the
 * latest variant of each per model, in R2 next to the stored files of the
 * model (its folder in `Model/Current/` or `Model/History/`, so a move to
 * history takes them along; no `docs_file` rows):
 * - `parts-<key>.zip`: the stored STL ZIP with its entries named after the
 *   project (`<stem>-body.stl`), plus the nameplate STLs
 *   (`<stem>-plate.stl`, `<stem>-plate-text.stl`) when there is one. The
 *   stored entries are not recompressed.
 * - `scene-<key>.glb`: the assembled scene for Blender: the base at the
 *   origin, the terrain parts on its pocket floor, the nameplate on its rim,
 *   each in its filament color.
 * Runs in the project's queue of `PlateFilesService`, because both read and
 * replace the project's nameplate files.
 */
@Injectable()
export class ModelBundleService {
  private readonly logger = new Logger(ModelBundleService.name);

  constructor(
    private readonly objectStorage: ObjectStorageService,
    private readonly plateFilesService: PlateFilesService,
  ) {}

  /**
   * `model.bundle`: build or reuse the file. Throws INVALID_PAYLOAD for a
   * bad payload (a GLB without the base facts or parts included, files of
   * another model), INVALID_PLATE_TEXT when the text does not fit, NOT_FOUND
   * when a stored model file is gone, STORAGE_UNAVAILABLE when R2 fails.
   */
  Bundle(payload: ModelBundlePayload): Promise<ModelBundleResult> {
    const base = payload?.base;
    const baseValid =
      base === null ||
      (typeof base === 'object' &&
        IsPositive(base.pocketFloorMm) &&
        IsPositive(base.heightMm) &&
        typeof base.filament?.hex === 'string' &&
        hexColorPattern.test(base.filament.hex));
    const valid =
      IsUuidV4(payload?.modelId) &&
      IsUuidV4(payload.projectId) &&
      (modelBundleKinds as readonly unknown[]).includes(payload.kind) &&
      IsDownloadStem(payload.downloadStem) &&
      IsBundleParts(payload.parts) &&
      baseValid &&
      (payload.plate === null || IsPlateSpec(payload.plate)) &&
      IsBundleFiles(payload.files, payload.projectId, payload.modelId);

    // The GLB places the parts in the base
    if (
      !valid ||
      (payload.kind === 'glb' && (!base || payload.parts.length === 0))
    ) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'Invalid model bundle payload',
      );
    }

    return this.plateFilesService.RunSerialized(payload.projectId, () =>
      payload.kind === 'glb' && base
        ? this.BuildGlb(payload, base)
        : this.BuildZip(payload),
    );
  }

  /**
   * The stored STL ZIP with its entries named after the download stem
   * (`mytrophy-<id8>-body.stl` becomes `<stem>-body.stl`), plus the
   * nameplate STLs when there is a nameplate.
   */
  private async BuildZip(
    payload: ModelBundlePayload,
  ): Promise<ModelBundleResult> {
    const { modelId, projectId, downloadStem } = payload;
    const plate = payload.plate
      ? await this.plateFilesService.Ensure(projectId, payload.plate)
      : null;
    const key = ShortHash({
      version: bundleVersion,
      downloadStem,
      plate: plate?.key ?? null,
    });

    return this.Store(payload.files, 'parts', 'zip', key, async () => {
      const storedPrefix = `${IdDownloadStem(modelId)}-`;
      const renamed = RenameZipEntries(
        await this.ReadModelFile(payload.files, 'parts', 'zip'),
        (name) =>
          name.startsWith(storedPrefix)
            ? `${downloadStem}-${name.slice(storedPrefix.length)}`
            : name,
      );

      if (!plate) {
        return renamed;
      }

      const [board, text] = await Promise.all([
        this.plateFilesService.ReadFile(plate.files['plate-board.stl']),
        this.plateFilesService.ReadFile(plate.files['plate-text.stl']),
      ]);

      return AppendZipEntries(renamed, {
        [`${downloadStem}-plate.stl`]: board,
        [`${downloadStem}-plate-text.stl`]: text,
      });
    });
  }

  /**
   * The assembled scene: base at the origin, every terrain part on the
   * pocket floor, the nameplate (when set) on the rim top.
   */
  private async BuildGlb(
    payload: ModelBundlePayload,
    base: NonNullable<ModelBundlePayload['base']>,
  ): Promise<ModelBundleResult> {
    const { projectId, parts, downloadStem, files } = payload;
    const plate = payload.plate
      ? await this.plateFilesService.Ensure(projectId, payload.plate)
      : null;
    const filamentKey = (filament: Filament): string[] => [
      filament.id,
      filament.hex.toLowerCase(),
      FilamentLabel(filament),
    ];
    const key = ShortHash({
      version: bundleVersion,
      downloadStem,
      parts,
      base: [base.pocketFloorMm, base.heightMm, filamentKey(base.filament)],
      plate: plate?.key ?? null,
    });

    return this.Store(files, 'scene', 'glb', key, async () => {
      const meshes: GlbMesh[] = [];
      const ReadMesh = async (
        data: Promise<Buffer>,
        name: string,
        color: string,
        offsetZ: number,
      ): Promise<void> => {
        const mesh = ParseBinaryStlIndexed(await data);

        meshes.push({
          name,
          color,
          positions: mesh.vertProperties,
          triVerts: mesh.triVerts,
          offset: [0, 0, offsetZ],
        });
      };

      await ReadMesh(
        this.ReadModelFile(files, modelBaseRole, 'stl'),
        `Base - ${FilamentLabel(base.filament)}`,
        base.filament.hex,
        0,
      );

      for (const part of parts) {
        await ReadMesh(
          this.ReadModelFile(files, part.role, 'stl'),
          part.name,
          part.color,
          base.pocketFloorMm,
        );
      }

      // The nameplate files are in the project's plate folder
      if (plate && payload.plate) {
        await ReadMesh(
          this.plateFilesService.ReadFile(plate.files['plate-board.stl']),
          PlatePartName(payload.plate.plate),
          payload.plate.plate.hex,
          base.heightMm,
        );
        await ReadMesh(
          this.plateFilesService.ReadFile(plate.files['plate-text.stl']),
          PlateTextPartName(payload.plate.plateText),
          payload.plate.plateText.hex,
          base.heightMm,
        );
      }

      return EncodeGlb(meshes, ModelDownloadName(downloadStem, 'scene', 'glb'));
    });
  }

  /**
   * Return the stored file of this key from the model's folder, or build and
   * put it there. A new file removes the model's older files of the same
   * role.
   */
  private async Store(
    files: ModelFile[],
    role: 'parts' | 'scene',
    format: 'zip' | 'glb',
    key: string,
    Build: () => Promise<Uint8Array>,
  ): Promise<ModelBundleResult> {
    const folder = ModelFolderOf(files.map((file) => file.path)) ?? '';
    const path = `${folder}${role}-${key}.${format}`;
    const existing = await CallObjectStorage(() =>
      this.objectStorage.HeadObject(path),
    );

    if (existing) {
      return { path, bytes: existing.bytes };
    }

    const started = Date.now();
    const data = await Build();

    await CallObjectStorage(() =>
      this.objectStorage.PutObject(path, data, modelFileContentTypes[format]),
    );

    const stalePattern = new RegExp(`^${role}-[0-9a-f]{16}\\.${format}$`);
    const stale = (
      await CallObjectStorage(() => this.objectStorage.ListAllObjects(folder))
    )
      .map((object) => object.key)
      .filter(
        (objectKey) =>
          objectKey !== path &&
          stalePattern.test(objectKey.slice(folder.length)),
      );

    if (stale.length > 0) {
      await CallObjectStorage(() => this.objectStorage.DeleteObjects(stale));
    }

    this.logger.log(
      `Model folder ${folder}: built ${role}-${key}.${format} (${data.byteLength} bytes) in ${Date.now() - started} ms`,
    );

    return { path, bytes: data.byteLength };
  }

  /**
   * A stored file of the model from R2; one not listed or gone is
   * NOT_FOUND.
   */
  private async ReadModelFile(
    files: ModelFile[],
    role: ModelFileRole,
    format: ModelFileFormat,
  ): Promise<Buffer> {
    const file = files.find(
      (item) => item.role === role && item.format === format,
    );
    const data = file
      ? await CallObjectStorage(() =>
          this.objectStorage.GetObjectOrNull(file.path),
        )
      : null;

    if (!data) {
      throw CreateRpcError(
        apiErrorCodes.notFound,
        `File ${role}.${format} of the model not found`,
      );
    }

    return data;
  }
}

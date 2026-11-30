import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  CreateRpcError,
  FilamentLabel,
  IsErrnoCode,
  ModelDownloadName,
  ModelFilePath,
  StorageService,
  storageAreas,
} from '@app/common';
import {
  apiErrorCodes,
  modelBaseRole,
  modelBundleKinds,
  modelPartRoles,
  type BundlePart,
  type Filament,
  type ModelBundlePayload,
  type ModelBundleResult,
  type PlateSpec,
} from '@app/contracts';
import { EncodeGlb, type GlbMesh } from '../export/glb-writer.js';
import { ParseBinaryStlIndexed } from '../export/stl-writer.js';
import { AppendZipEntries } from '../export/zip-append.js';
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

/**
 * True for the parts list of a bundle: known, unique part roles, each with a
 * name and a hex color.
 */
function IsBundleParts(value: unknown): value is BundlePart[] {
  if (!Array.isArray(value) || value.length === 0) {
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
 * Builds the model files made at download (`model.bundle`) and keeps the
 * latest variant of each per model:
 * - `models/<id>/parts-<key>.zip`: the stored STL ZIP plus the nameplate
 *   STLs (`…-plate.stl`, `…-plate-text.stl`), appended without
 *   recompressing the stored entries.
 * - `models/<id>/scene-<key>.glb`: the assembled scene for Blender: the base
 *   at the origin, the terrain parts on its pocket floor, the nameplate on
 *   its rim, each in its filament color.
 * Runs in the project's queue of `PlateFilesService`, because both read and
 * replace the project's nameplate files.
 */
@Injectable()
export class ModelBundleService {
  private readonly logger = new Logger(ModelBundleService.name);

  constructor(
    private readonly storageService: StorageService,
    private readonly plateFilesService: PlateFilesService,
  ) {}

  /**
   * `model.bundle`: build or reuse the file. Throws INVALID_PAYLOAD for a
   * bad payload (a ZIP without a nameplate included), INVALID_PLATE_TEXT
   * when the text does not fit, NOT_FOUND when a stored model file is gone.
   */
  Bundle(payload: ModelBundlePayload): Promise<ModelBundleResult> {
    const base = payload?.base;
    const valid =
      IsUuidV4(payload?.modelId) &&
      IsUuidV4(payload.projectId) &&
      (modelBundleKinds as readonly unknown[]).includes(payload.kind) &&
      IsBundleParts(payload.parts) &&
      typeof base === 'object' &&
      base !== null &&
      IsPositive(base.pocketFloorMm) &&
      IsPositive(base.heightMm) &&
      typeof base.filament?.hex === 'string' &&
      hexColorPattern.test(base.filament.hex) &&
      (payload.plate === null || IsPlateSpec(payload.plate));
    const plate = valid ? payload.plate : null;

    // A ZIP is only built with a nameplate (else the stored one is served)
    if (!valid || (payload.kind === 'zip' && !plate)) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'Invalid model bundle payload',
      );
    }

    return this.plateFilesService.RunSerialized(payload.projectId, () =>
      payload.kind === 'zip' && plate
        ? this.BuildZip(payload, plate)
        : this.BuildGlb(payload),
    );
  }

  /**
   * The stored STL ZIP with the nameplate STLs added.
   */
  private async BuildZip(
    payload: ModelBundlePayload,
    spec: PlateSpec,
  ): Promise<ModelBundleResult> {
    const { modelId, projectId } = payload;
    const plate = await this.plateFilesService.Ensure(projectId, spec);
    const key = ShortHash({ version: bundleVersion, plate: plate.key });

    return this.Store(modelId, 'parts', 'zip', key, async () => {
      const [stored, board, text] = await Promise.all([
        this.ReadModelFile(ModelFilePath(modelId, 'parts', 'zip')),
        this.storageService.ReadFile(plate.files['plate-board.stl']),
        this.storageService.ReadFile(plate.files['plate-text.stl']),
      ]);
      const prefix = `mytrophy-${modelId.slice(0, 8)}`;

      return AppendZipEntries(stored, {
        [`${prefix}-plate.stl`]: board,
        [`${prefix}-plate-text.stl`]: text,
      });
    });
  }

  /**
   * The assembled scene: base at the origin, every terrain part on the
   * pocket floor, the nameplate (when set) on the rim top.
   */
  private async BuildGlb(
    payload: ModelBundlePayload,
  ): Promise<ModelBundleResult> {
    const { modelId, projectId, parts, base } = payload;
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
      parts,
      base: [base.pocketFloorMm, base.heightMm, filamentKey(base.filament)],
      plate: plate?.key ?? null,
    });

    return this.Store(modelId, 'scene', 'glb', key, async () => {
      const meshes: GlbMesh[] = [];
      const ReadMesh = async (
        path: string,
        name: string,
        color: string,
        offsetZ: number,
      ): Promise<void> => {
        const mesh = ParseBinaryStlIndexed(await this.ReadModelFile(path));

        meshes.push({
          name,
          color,
          positions: mesh.vertProperties,
          triVerts: mesh.triVerts,
          offset: [0, 0, offsetZ],
        });
      };

      await ReadMesh(
        ModelFilePath(modelId, modelBaseRole, 'stl'),
        `Base - ${FilamentLabel(base.filament)}`,
        base.filament.hex,
        0,
      );

      for (const part of parts) {
        await ReadMesh(
          ModelFilePath(modelId, part.role, 'stl'),
          part.name,
          part.color,
          base.pocketFloorMm,
        );
      }

      if (plate && payload.plate) {
        await ReadMesh(
          plate.files['plate-board.stl'],
          PlatePartName(payload.plate.plate),
          payload.plate.plate.hex,
          base.heightMm,
        );
        await ReadMesh(
          plate.files['plate-text.stl'],
          PlateTextPartName(payload.plate.plateText),
          payload.plate.plateText.hex,
          base.heightMm,
        );
      }

      return EncodeGlb(meshes, ModelDownloadName(modelId, 'scene', 'glb'));
    });
  }

  /**
   * Return the stored file of this key, or build and store it. A new file
   * removes the model's older files of the same role.
   */
  private async Store(
    modelId: string,
    role: 'parts' | 'scene',
    format: 'zip' | 'glb',
    key: string,
    Build: () => Promise<Uint8Array>,
  ): Promise<ModelBundleResult> {
    const folder = `${storageAreas.models}/${modelId}`;
    const path = `${folder}/${role}-${key}.${format}`;
    const existing = await this.storageService.Stat(path);

    if (existing) {
      return { path, bytes: existing.bytes };
    }

    const started = Date.now();
    const saved = await this.storageService.WriteFile(path, await Build());
    const stalePattern = new RegExp(`^${role}-[0-9a-f]{16}\\.${format}$`);
    const stale = (await this.storageService.ListFiles(folder)).filter(
      (name) => stalePattern.test(name) && `${folder}/${name}` !== path,
    );

    await Promise.all(
      stale.map((name) => this.storageService.Remove(`${folder}/${name}`)),
    );
    this.logger.log(
      `Model ${modelId}: built ${role}-${key}.${format} (${saved.bytes} bytes) in ${Date.now() - started} ms`,
    );

    return { path, bytes: saved.bytes };
  }

  /**
   * A stored model file; a missing one is NOT_FOUND.
   */
  private async ReadModelFile(path: string): Promise<Buffer> {
    try {
      return await this.storageService.ReadFile(path);
    } catch (error) {
      if (IsErrnoCode(error, 'ENOENT')) {
        throw CreateRpcError(apiErrorCodes.notFound, `File ${path} not found`);
      }

      throw error;
    }
  }
}

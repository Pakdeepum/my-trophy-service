import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  CallObjectStorage,
  CreateRpcError,
  FileClientService,
  FilamentLabel,
  IsProjectPlateKey,
  ManifoldService,
  NormalizePlateLines,
  ObjectStorageService,
} from '@app/common';
import {
  apiErrorCodes,
  frameShapes,
  frameSizesMm,
  modelFileContentTypes,
  plateFileNames,
  projectSettingLimits,
  type BuildPlatePayload,
  type BuildPlateResult,
  type Filament,
  type FrameSizeMm,
  type PlateFileName,
  type PlateSpec,
} from '@app/contracts';
import { BuildPlateSolids } from './plate-solid.js';
import {
  EncodeMergedStl,
  EncodePlateStl,
  EncodePlateThreeMf,
} from './plate-files.js';

/**
 * Version of the nameplate files. Raise it when the plate geometry or the
 * font changes, so cached files are built again.
 */
export const plateFilesVersion = 1;

const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hexColorPattern = /^#[0-9a-f]{6}$/i;

/**
 * Stored nameplate files of one variant: its key and the R2 key of each
 * file.
 */
export interface StoredPlate {
  key: string;
  files: Record<PlateFileName, string>;
}

/**
 * True for a filament with the fields a part name and color need.
 */
function IsPartFilament(value: unknown): value is Filament {
  const filament = value as Partial<Filament> | null;

  return (
    typeof filament === 'object' &&
    filament !== null &&
    typeof filament.id === 'string' &&
    typeof filament.brand === 'string' &&
    typeof filament.group === 'string' &&
    typeof filament.name === 'string' &&
    (filament.code === undefined || typeof filament.code === 'string') &&
    typeof filament.hex === 'string' &&
    hexColorPattern.test(filament.hex)
  );
}

/**
 * True for a nameplate spec with a known shape and size, string lines and
 * the two filaments. The text itself is checked by `CheckPlateText`.
 */
export function IsPlateSpec(value: unknown): value is PlateSpec {
  const spec = value as Partial<PlateSpec> | null;

  return (
    typeof spec === 'object' &&
    spec !== null &&
    (frameShapes as readonly unknown[]).includes(spec.shape) &&
    (frameSizesMm as readonly unknown[]).includes(spec.sizeMm) &&
    Array.isArray(spec.lines) &&
    spec.lines.length <= projectSettingLimits.maxPlateLines &&
    spec.lines.every(
      (line) =>
        typeof line === 'string' &&
        line.length <= projectSettingLimits.maxPlateLineChars,
    ) &&
    IsPartFilament(spec.plate) &&
    IsPartFilament(spec.plateText)
  );
}

/**
 * True for a UUID v4 (project and model ids).
 */
export function IsUuidV4(value: unknown): value is string {
  return typeof value === 'string' && uuidV4Pattern.test(value);
}

/**
 * Key of a nameplate variant: everything its files depend on (the version,
 * shape, size, text, and both filaments' ids, colors and labels).
 */
export function PlateKey(spec: PlateSpec): string {
  const filament = (item: Filament): string[] => [
    item.id,
    item.hex.toLowerCase(),
    FilamentLabel(item),
  ];

  return createHash('sha256')
    .update(
      JSON.stringify({
        version: plateFilesVersion,
        shape: spec.shape,
        sizeMm: spec.sizeMm,
        lines: NormalizePlateLines(spec.lines),
        plate: filament(spec.plate),
        plateText: filament(spec.plateText),
      }),
    )
    .digest('hex')
    .slice(0, 16);
}

/**
 * Part name of the plate in the 3MF, e.g. `Plate - Bambu Lab PLA Basic
 * Black (10101)`.
 */
export function PlatePartName(filament: Filament): string {
  return `Plate - ${FilamentLabel(filament)}`;
}

/**
 * Part name of the letters in the 3MF, e.g. `Plate text - Bambu Lab PLA
 * Basic Jade White (10100)`.
 */
export function PlateTextPartName(filament: Filament): string {
  return `Plate text - ${FilamentLabel(filament)}`;
}

/**
 * docs_type of a nameplate file by its extension (docs/database-spec.md 3.1).
 */
function PlateDocsType(name: PlateFileName): string {
  return name.endsWith('.3mf') ? 'PLATE_3MF' : 'PLATE_STL';
}

/**
 * Builds the nameplate files of a project in R2 and keeps the latest
 * variant: `Model/Current/<projectId>/plate/<key>-<file>` for every file in
 * `plateFileNames` (the keys come from file-service). These files are
 * computed, so they get no `docs_file` row. Work for one project runs one at
 * a time (`RunSerialized`), because a new variant removes the older files
 * of the project.
 */
@Injectable()
export class PlateFilesService {
  private readonly logger = new Logger(PlateFilesService.name);
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly objectStorage: ObjectStorageService,
    private readonly fileClientService: FileClientService,
    private readonly manifoldService: ManifoldService,
  ) {}

  /**
   * `model.buildPlate`: the nameplate files of a project's current text.
   * Throws INVALID_PAYLOAD for a bad payload, INVALID_PLATE_TEXT when the
   * text does not fit the shape and size, STORAGE_UNAVAILABLE when R2
   * fails.
   */
  async Build(payload: BuildPlatePayload): Promise<BuildPlateResult> {
    if (!IsUuidV4(payload?.projectId) || !IsPlateSpec(payload.plate)) {
      throw CreateRpcError(
        apiErrorCodes.invalidPayload,
        'Invalid plate payload',
      );
    }

    const stored = await this.RunSerialized(payload.projectId, () =>
      this.Ensure(payload.projectId, payload.plate),
    );

    return { files: stored.files };
  }

  /**
   * Run tasks of one project one after another. A failed task does not
   * block the tasks queued after it.
   */
  RunSerialized<T>(projectId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(projectId) ?? Promise.resolve();
    const result = previous.then(task);
    const tail = result.catch(() => undefined);

    this.queues.set(projectId, tail);

    // Drop the queue entry once the project is idle
    void tail.then(() => {
      if (this.queues.get(projectId) === tail) {
        this.queues.delete(projectId);
      }
    });

    return result;
  }

  /**
   * The stored files of a nameplate variant, built when one is missing.
   * Building removes the project's files of other variants. Call it inside
   * `RunSerialized` for the project.
   */
  async Ensure(projectId: string, spec: PlateSpec): Promise<StoredPlate> {
    const key = PlateKey(spec);
    const files = await this.ResolveFiles(projectId, key);
    const prefix = files['plate.3mf'].slice(
      0,
      files['plate.3mf'].lastIndexOf('/') + 1,
    );
    const listed = await CallObjectStorage(() =>
      this.objectStorage.ListAllObjects(prefix),
    );
    const listedKeys = new Set(listed.map((object) => object.key));

    if (Object.values(files).every((file) => listedKeys.has(file))) {
      return { key, files };
    }

    const started = Date.now();
    const wasm = this.manifoldService.GetToplevel();
    const solids = BuildPlateSolids(wasm, {
      shape: spec.shape,
      sizeMm: spec.sizeMm as FrameSizeMm,
      lines: NormalizePlateLines(spec.lines),
    });
    let data: Record<PlateFileName, Uint8Array>;

    try {
      data = {
        'plate.3mf': await EncodePlateThreeMf(
          solids,
          { name: PlatePartName(spec.plate), color: spec.plate.hex },
          {
            name: PlateTextPartName(spec.plateText),
            color: spec.plateText.hex,
          },
        ),
        'plate.stl': EncodePlateStl(solids),
        'plate-board.stl': EncodeMergedStl([solids.plate]),
        'plate-text.stl': EncodeMergedStl([solids.letters]),
      };
    } finally {
      solids.plate.delete();
      solids.letters.delete();
    }

    await CallObjectStorage(() =>
      Promise.all(
        plateFileNames.map((name) =>
          this.objectStorage.PutObject(
            files[name],
            data[name],
            modelFileContentTypes[name.endsWith('.3mf') ? '3mf' : 'stl'],
          ),
        ),
      ),
    );

    // Only the latest variant of a project is kept
    const stale = listed
      .map((object) => object.key)
      .filter((file) => !file.startsWith(`${prefix}${key}-`));

    if (stale.length > 0) {
      await CallObjectStorage(() => this.objectStorage.DeleteObjects(stale));
    }

    this.logger.log(
      `Plate ${key} of project ${projectId}: ${spec.shape} ${spec.sizeMm} mm, ${Date.now() - started} ms`,
    );

    return { key, files };
  }

  /**
   * A stored nameplate file (from `Ensure`). A missing one is NOT_FOUND.
   */
  async ReadFile(fileKey: string): Promise<Buffer> {
    const data = await CallObjectStorage(() =>
      this.objectStorage.GetObjectOrNull(fileKey),
    );

    if (!data) {
      throw CreateRpcError(apiErrorCodes.notFound, `File ${fileKey} not found`);
    }

    return data;
  }

  /**
   * The R2 key of every file of a variant, from file-service. Each must be
   * a nameplate key of the project, all in one folder.
   */
  private async ResolveFiles(
    projectId: string,
    key: string,
  ): Promise<Record<PlateFileName, string>> {
    const resolved = await Promise.all(
      plateFileNames.map(async (name) => {
        const { key: fileKey } = await this.fileClientService.ResolveKey({
          docsTypeCode: PlateDocsType(name),
          vars: { projectId },
          fileName: `${key}-${name}`,
        });

        return [name, fileKey] as const;
      }),
    );
    const folders = new Set(
      resolved.map(([, fileKey]) =>
        fileKey.slice(0, fileKey.lastIndexOf('/') + 1),
      ),
    );

    if (
      folders.size !== 1 ||
      !resolved.every(([, fileKey]) => IsProjectPlateKey(fileKey, projectId))
    ) {
      throw new Error(
        `Unexpected nameplate keys for project ${projectId}: ${resolved.map(([, fileKey]) => fileKey).join(', ')}`,
      );
    }

    return Object.fromEntries(resolved) as Record<PlateFileName, string>;
  }
}

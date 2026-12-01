import type {
  GpxFileRecord,
  GpxFileSummary,
  ProjectRecord,
} from '@app/contracts';

/**
 * A project as stored (before `WithProjectDefaults`), with its GPX upload
 * without the route points.
 */
export interface StoredProject {
  project: ProjectRecord;
  gpxFile: GpxFileSummary;
}

/**
 * A registered GPX file (`docs_file` of type `GPX`) that a new project can
 * use.
 */
export interface GpxUpload {
  fileId: string;
  objectKey: string;
  originalName: string | null;
  bytes: number;
}

/**
 * Data access for projects and their GPX uploads.
 */
export interface ProjectRepository {
  /**
   * Every project that has a GPX upload.
   */
  FindAll(): Promise<StoredProject[]>;

  /**
   * One project with its GPX upload, or null.
   */
  FindById(id: string): Promise<StoredProject | null>;

  /**
   * True when the project exists.
   */
  Exists(id: string): Promise<boolean>;

  /**
   * The GPX upload of a project with its route points, or null.
   */
  FindGpxFile(projectId: string): Promise<GpxFileRecord | null>;

  /**
   * A registered GPX file by its `docs_file` id, or null.
   */
  FindGpxUpload(fileId: string): Promise<GpxUpload | null>;

  /**
   * Store a new project and its GPX upload together (all or nothing).
   */
  Create(project: ProjectRecord, gpxFile: GpxFileRecord): Promise<void>;

  /**
   * Change one project while no other update of it can run: `Change` gets
   * the stored project and returns the new record, which is written. An
   * error from `Change` writes nothing. Returns null for an unknown id.
   */
  UpdateLocked(
    id: string,
    Change: (stored: StoredProject) => ProjectRecord,
  ): Promise<StoredProject | null>;
}

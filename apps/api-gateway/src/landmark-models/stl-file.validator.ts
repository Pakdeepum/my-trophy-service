import { FileValidator } from '@nestjs/common';
import { landmarkModelUpload } from '@app/contracts';

/**
 * Fields of a multer file this validator reads.
 */
interface UploadedFileLike {
  size: number;
  originalname?: unknown;
}

/**
 * Validates an uploaded landmark model before it is saved: non-empty, with
 * the `.stl` extension. Browsers send STL under many mime types (or none),
 * so the type is not checked; model-service reads the content.
 */
export class StlFileValidator extends FileValidator<Record<string, never>> {
  /**
   * FileValidator API: true when the file looks like an STL file.
   */
  isValid(file?: unknown): boolean {
    if (
      typeof file !== 'object' ||
      file === null ||
      Array.isArray(file) ||
      typeof (file as { size?: unknown }).size !== 'number'
    ) {
      return false;
    }

    const upload = file as UploadedFileLike;
    const originalName =
      typeof upload.originalname === 'string' ? upload.originalname : '';

    return (
      upload.size > 0 &&
      originalName.toLowerCase().endsWith(landmarkModelUpload.extension)
    );
  }

  /**
   * FileValidator API: message for an invalid file.
   */
  buildErrorMessage(): string {
    return 'Please upload a non-empty .stl file';
  }
}

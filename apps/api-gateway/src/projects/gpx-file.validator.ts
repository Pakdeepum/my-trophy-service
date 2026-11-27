import { FileValidator } from '@nestjs/common';
import { gpxUpload } from '@app/contracts';

/**
 * Fields of a multer file this validator reads.
 */
interface UploadedFileLike {
  size: number;
  mimetype?: string;
  buffer?: Buffer;
  originalname?: unknown;
}

const allowedMimeTypes = new Set([
  'application/gpx+xml',
  'application/xml',
  'text/xml',
  'application/octet-stream',
  '',
]);
const sniffBytes = 4096;

/**
 * Validates an uploaded GPX file: non-empty, `.gpx` extension, XML-like
 * mime type, and a `<gpx` tag near the start.
 * Browsers on Windows often send `.gpx` as octet-stream, so the built-in
 * magic-number `FileTypeValidator` cannot be used.
 */
export class GpxFileValidator extends FileValidator<Record<string, never>> {
  /**
   * FileValidator API: true when the file looks like a GPX file.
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
    const head = upload.buffer
      ? upload.buffer.subarray(0, sniffBytes).toString('utf8')
      : '';

    return (
      upload.size > 0 &&
      originalName.toLowerCase().endsWith(gpxUpload.extension) &&
      allowedMimeTypes.has(upload.mimetype ?? '') &&
      head.includes('<gpx')
    );
  }

  /**
   * FileValidator API: message for an invalid file.
   */
  buildErrorMessage(): string {
    return 'Please upload a non-empty .gpx file';
  }
}

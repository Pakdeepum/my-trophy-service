import { GpxFileValidator } from './gpx-file.validator.js';

/**
 * Build a fake multer file.
 */
function FakeFile(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const buffer = Buffer.from('<?xml version="1.0"?><gpx version="1.1"></gpx>');

  return {
    originalname: 'run.gpx',
    mimetype: 'application/octet-stream',
    size: buffer.length,
    buffer,
    ...overrides,
  };
}

describe('GpxFileValidator', () => {
  const validator = new GpxFileValidator({});

  it('accepts a .gpx file sent as octet-stream', () => {
    expect(validator.isValid(FakeFile())).toBe(true);
  });

  it('accepts an upper-case extension and an XML mime type', () => {
    expect(
      validator.isValid(
        FakeFile({ originalname: 'RUN.GPX', mimetype: 'text/xml' }),
      ),
    ).toBe(true);
  });

  it.each([
    ['wrong extension', { originalname: 'run.txt' }],
    ['empty file', { size: 0 }],
    ['wrong mime type', { mimetype: 'image/png' }],
    ['no gpx tag', { buffer: Buffer.from('<kml></kml>') }],
  ])('rejects %s', (_, overrides) => {
    expect(validator.isValid(FakeFile(overrides))).toBe(false);
  });

  it('rejects a missing file', () => {
    expect(validator.isValid(undefined)).toBe(false);
  });
});

import { StlFileValidator } from './stl-file.validator.js';

describe('StlFileValidator', () => {
  const validator = new StlFileValidator({});

  it('accepts a non-empty .stl file of any mime type', () => {
    expect(
      validator.isValid({
        size: 10,
        originalname: 'Chedi.STL',
        mimetype: 'application/octet-stream',
      }),
    ).toBe(true);
    expect(validator.isValid({ size: 10, originalname: 'chedi.stl' })).toBe(
      true,
    );
  });

  it('rejects empty files, other extensions and missing files', () => {
    expect(validator.isValid({ size: 0, originalname: 'chedi.stl' })).toBe(
      false,
    );
    expect(validator.isValid({ size: 10, originalname: 'chedi.obj' })).toBe(
      false,
    );
    expect(validator.isValid(undefined)).toBe(false);
  });
});

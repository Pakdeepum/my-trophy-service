import {
  BuildObjectKey,
  BuildObjectPrefix,
  FillSubPath,
  IsSafeFileName,
  IsSafeObjectKey,
  SwapKeyPrefix,
} from './object-keys.js';

const projectId = 'f5bc192c-f9c7-4998-bb90-cc35cb79d7d1';
const modelId = '01891e11-44b4-44b6-b917-7b98d6ae1da7';

describe('IsSafeObjectKey', () => {
  it('accepts keys and prefixes', () => {
    expect(IsSafeObjectKey('Model/Current/a/body.stl')).toBe(true);
    expect(IsSafeObjectKey('Base/bases/')).toBe(true);
  });

  it('rejects traversal, empty segments, leading slashes and other characters', () => {
    for (const key of [
      '',
      '/Base/x.stl',
      'Base//x.stl',
      'Base/../x.stl',
      'Base/./x.stl',
      'Base\\x.stl',
      'Base/ x.stl',
      'Base/ไทย.stl',
      'a'.repeat(1025),
    ]) {
      expect(IsSafeObjectKey(key)).toBe(false);
    }
  });
});

describe('IsSafeFileName', () => {
  it('accepts plain names and rejects paths', () => {
    expect(IsSafeFileName('parts-26d25c02.zip')).toBe(true);
    expect(IsSafeFileName('a/b.stl')).toBe(false);
    expect(IsSafeFileName('.hidden')).toBe(false);
    expect(IsSafeFileName('a..b')).toBe(false);
  });
});

describe('FillSubPath', () => {
  it('fills uuids in lower case', () => {
    expect(
      FillSubPath('{projectId}/{modelId}/', {
        projectId: projectId.toUpperCase(),
        modelId,
      }),
    ).toBe(`${projectId}/${modelId}/`);
    expect(FillSubPath('', {})).toBe('');
    expect(FillSubPath('bases/', {})).toBe('bases/');
  });

  it('rejects unknown placeholders, missing or bad values and a missing slash', () => {
    expect(() => FillSubPath('{userId}/', {})).toThrow(/Unknown placeholder/);
    expect(() => FillSubPath('{projectId}/', {})).toThrow(/must be a uuid/);
    expect(() => FillSubPath('{projectId}/', { projectId: '../x' })).toThrow(
      /must be a uuid/,
    );
    expect(() => FillSubPath('{projectId}', { projectId })).toThrow(
      /must end with/,
    );
  });
});

describe('BuildObjectKey', () => {
  it('joins the folder, the sub path and the file name', () => {
    expect(
      BuildObjectKey(
        'Model/Current/',
        '{projectId}/{modelId}/',
        { projectId, modelId },
        'body.stl',
      ),
    ).toBe(`Model/Current/${projectId}/${modelId}/body.stl`);
    expect(
      BuildObjectPrefix('Model/Current/', '{projectId}/', { projectId }),
    ).toBe(`Model/Current/${projectId}/`);
  });

  it('rejects an unsafe file name', () => {
    expect(() => BuildObjectKey('Base/', 'bases/', {}, '../x.stl')).toThrow(
      /Unsafe file name/,
    );
  });
});

describe('SwapKeyPrefix', () => {
  it('moves a key to another prefix', () => {
    expect(
      SwapKeyPrefix(
        'Model/Current/a/b.stl',
        'Model/Current/',
        'Model/History/',
      ),
    ).toBe('Model/History/a/b.stl');
  });

  it('rejects a key outside the prefix', () => {
    expect(() =>
      SwapKeyPrefix('Base/a.stl', 'Model/Current/', 'Model/History/'),
    ).toThrow(/is not under/);
  });
});

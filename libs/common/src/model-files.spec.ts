import {
  IsModelFileCombo,
  ModelDownloadName,
  ModelFilePath,
  ParseModelFileName,
  RouteFilePath,
  routeFilePathPattern,
} from './model-files.js';

const modelId = '0f8e2c4a-1b2c-4d3e-8f00-112233445566';

describe('model file helpers', () => {
  it('pairs part roles with STL and bundles with 3MF or ZIP', () => {
    expect(IsModelFileCombo('body', 'stl')).toBe(true);
    expect(IsModelFileCombo('route', 'stl')).toBe(true);
    expect(IsModelFileCombo('model', '3mf')).toBe(true);
    expect(IsModelFileCombo('parts', 'zip')).toBe(true);
    expect(IsModelFileCombo('route', '3mf')).toBe(false);
    expect(IsModelFileCombo('model', 'stl')).toBe(false);
    expect(IsModelFileCombo('other', 'stl')).toBe(false);
    expect(IsModelFileCombo('base', 'stl')).toBe(true);
    expect(IsModelFileCombo('base', '3mf')).toBe(false);
  });

  it('parses download names', () => {
    expect(ParseModelFileName('model.3mf')).toEqual({
      role: 'model',
      format: '3mf',
    });
    expect(ParseModelFileName('route.stl')).toEqual({
      role: 'route',
      format: 'stl',
    });
    expect(ParseModelFileName('base.stl')).toEqual({
      role: 'base',
      format: 'stl',
    });
    expect(ParseModelFileName('route.3mf')).toBeNull();
    expect(ParseModelFileName('../body.stl')).toBeNull();
    expect(ParseModelFileName('body.STL')).toBeNull();
  });

  it('builds storage paths and download names', () => {
    expect(ModelFilePath(modelId, 'parts', 'zip')).toBe(
      `models/${modelId}/parts.zip`,
    );
    expect(ModelDownloadName(modelId, 'model', '3mf')).toBe(
      'mytrophy-0f8e2c4a.3mf',
    );
    expect(ModelDownloadName(modelId, 'parts', 'zip')).toBe(
      'mytrophy-0f8e2c4a-stl.zip',
    );
    expect(ModelDownloadName(modelId, 'base', 'stl')).toBe(
      'mytrophy-0f8e2c4a-base.stl',
    );
    expect(ModelDownloadName(modelId, 'route', 'stl')).toBe(
      'mytrophy-0f8e2c4a-route.stl',
    );
  });

  it('builds route file paths that match the pattern', () => {
    expect(routeFilePathPattern.test(RouteFilePath(modelId))).toBe(true);
    expect(routeFilePathPattern.test('routes/../x.json')).toBe(false);
  });
});

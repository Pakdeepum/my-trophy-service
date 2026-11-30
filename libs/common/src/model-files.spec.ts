import {
  IsModelFileCombo,
  ModelDownloadName,
  ModelFilePath,
  ParseModelFileName,
  ParsePlateFileName,
  PlateDownloadName,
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
    expect(IsModelFileCombo('base', '3mf')).toBe(true);
    expect(IsModelFileCombo('base', 'zip')).toBe(false);
    expect(IsModelFileCombo('piece', 'stl')).toBe(true);
    expect(IsModelFileCombo('piece', '3mf')).toBe(false);
    expect(IsModelFileCombo('scene', 'glb')).toBe(true);
    expect(IsModelFileCombo('body', 'glb')).toBe(false);
    expect(IsModelFileCombo('toString', 'stl')).toBe(false);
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
    expect(ParseModelFileName('scene.glb')).toEqual({
      role: 'scene',
      format: 'glb',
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
    expect(ModelDownloadName(modelId, 'base', '3mf')).toBe(
      'mytrophy-0f8e2c4a-base.3mf',
    );
    expect(ModelDownloadName(modelId, 'piece', 'stl')).toBe(
      'mytrophy-0f8e2c4a-piece.stl',
    );
    expect(ModelDownloadName(modelId, 'scene', 'glb')).toBe(
      'mytrophy-0f8e2c4a.glb',
    );
  });

  it('parses nameplate file names and names their downloads', () => {
    expect(ParsePlateFileName('plate.3mf')).toBe('plate.3mf');
    expect(ParsePlateFileName('plate-text.stl')).toBe('plate-text.stl');
    expect(ParsePlateFileName('plate.zip')).toBeNull();
    expect(ParsePlateFileName('../plate.stl')).toBeNull();
    expect(PlateDownloadName(modelId, 'plate.stl')).toBe(
      'mytrophy-0f8e2c4a-plate.stl',
    );
  });

  it('builds route file paths that match the pattern', () => {
    expect(routeFilePathPattern.test(RouteFilePath(modelId))).toBe(true);
    expect(routeFilePathPattern.test('routes/../x.json')).toBe(false);
  });
});

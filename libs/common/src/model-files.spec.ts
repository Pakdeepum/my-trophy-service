import {
  AttachmentDisposition,
  DownloadStem,
  IdDownloadStem,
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
    const stem = IdDownloadStem(modelId);

    expect(stem).toBe('mytrophy-0f8e2c4a');
    expect(ModelFilePath(modelId, 'parts', 'zip')).toBe(
      `models/${modelId}/parts.zip`,
    );
    expect(ModelDownloadName(stem, 'model', '3mf')).toBe(
      'mytrophy-0f8e2c4a.3mf',
    );
    expect(ModelDownloadName(stem, 'parts', 'zip')).toBe(
      'mytrophy-0f8e2c4a-stl.zip',
    );
    expect(ModelDownloadName(stem, 'base', 'stl')).toBe(
      'mytrophy-0f8e2c4a-base.stl',
    );
    expect(ModelDownloadName(stem, 'route', 'stl')).toBe(
      'mytrophy-0f8e2c4a-route.stl',
    );
    expect(ModelDownloadName(stem, 'base', '3mf')).toBe(
      'mytrophy-0f8e2c4a-base.3mf',
    );
    expect(ModelDownloadName(stem, 'piece', 'stl')).toBe(
      'mytrophy-0f8e2c4a-piece.stl',
    );
    expect(ModelDownloadName(stem, 'scene', 'glb')).toBe(
      'mytrophy-0f8e2c4a.glb',
    );
  });

  it('names downloads after the project without spaces and unsafe characters', () => {
    expect(DownloadStem('ATM - 10.19 กม. - 29 พ.ย.', modelId)).toBe(
      'mytrophy-ATM-10.19กม.-29พ.ย.',
    );
    expect(DownloadStem('a/b\\c:d*e?f"g<h>i|j\tk', modelId)).toBe(
      'mytrophy-abcdefghijk',
    );
    expect(DownloadStem('  / ?  ', modelId)).toBe('mytrophy-0f8e2c4a');

    // At most 150 UTF-8 bytes of name: 50 Thai characters
    expect(DownloadStem('ก'.repeat(120), modelId)).toBe(
      `mytrophy-${'ก'.repeat(50)}`,
    );
  });

  it('parses nameplate file names and names their downloads', () => {
    expect(ParsePlateFileName('plate.3mf')).toBe('plate.3mf');
    expect(ParsePlateFileName('plate-text.stl')).toBe('plate-text.stl');
    expect(ParsePlateFileName('plate.zip')).toBeNull();
    expect(ParsePlateFileName('../plate.stl')).toBeNull();
    expect(PlateDownloadName('mytrophy-ATM', 'plate.stl')).toBe(
      'mytrophy-ATM-plate.stl',
    );
  });

  it('writes an ASCII Content-Disposition with the UTF-8 name', () => {
    expect(
      AttachmentDisposition("mytrophy-กม.(1)'.3mf", 'mytrophy-0f8e2c4a.3mf'),
    ).toBe(
      'attachment; filename="mytrophy-0f8e2c4a.3mf"; ' +
        "filename*=UTF-8''mytrophy-%E0%B8%81%E0%B8%A1.%281%29%27.3mf",
    );
    expect(AttachmentDisposition('x', 'กa"')).toBe(
      'attachment; filename="_a_"; filename*=UTF-8\'\'x',
    );
  });

  it('builds route file paths that match the pattern', () => {
    expect(routeFilePathPattern.test(RouteFilePath(modelId))).toBe(true);
    expect(routeFilePathPattern.test('routes/../x.json')).toBe(false);
  });
});

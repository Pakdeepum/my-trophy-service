import {
  AttachmentDisposition,
  DownloadStem,
  IdDownloadStem,
  IsModelFileCombo,
  ModelDownloadName,
  ModelFileDocsType,
  ModelFolderOf,
  ParseModelFileName,
  ParsePlateFileName,
  PlateDownloadName,
  IsModelFileKey,
  IsProjectGpxKey,
  IsProjectPlateKey,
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

  it('checks model file keys, finds their folder and names their docs type', () => {
    const projectId = '6f1e2d3c-4b5a-4c6d-8e7f-001122334455';
    const current = `Model/Current/${projectId}/${modelId}/`;

    expect(IsModelFileKey(`${current}body.stl`, projectId, modelId)).toBe(true);
    expect(
      IsModelFileKey(
        `Model/History/${projectId}/${modelId}/parts-0123456789abcdef.zip`,
        projectId,
        modelId,
      ),
    ).toBe(true);
    expect(IsModelFileKey(`${current}x/body.stl`, projectId, modelId)).toBe(
      false,
    );
    expect(
      IsModelFileKey(
        `Model/Current/${projectId}/${projectId}/body.stl`,
        projectId,
        modelId,
      ),
    ).toBe(false);
    expect(
      IsModelFileKey(`models/${modelId}/body.stl`, projectId, modelId),
    ).toBe(false);

    expect(ModelFolderOf([`${current}body.stl`, `${current}parts.zip`])).toBe(
      current,
    );
    expect(
      ModelFolderOf([
        `${current}body.stl`,
        `Model/History/${projectId}/${modelId}/parts.zip`,
      ]),
    ).toBeNull();

    expect(ModelFileDocsType('water', 'stl')).toBe('MODEL_PART_STL');
    expect(ModelFileDocsType('base', '3mf')).toBe('MODEL_BASE_3MF');
    expect(ModelFileDocsType('parts', 'zip')).toBe('MODEL_PARTS_ZIP');
    expect(() => ModelFileDocsType('model', 'zip')).toThrow();
  });

  it('checks the R2 keys of the route, GPX and nameplate files', () => {
    const projectId = '6f1e2d3c-4b5a-4c6d-8e7f-001122334455';
    const otherId = '00000000-0000-4000-8000-000000000001';

    expect(
      routeFilePathPattern.test(`Model/Current/${projectId}/route.json`),
    ).toBe(true);
    expect(routeFilePathPattern.test('routes/../x.json')).toBe(false);
    expect(
      routeFilePathPattern.test(`Model/History/${projectId}/route.json`),
    ).toBe(false);

    expect(
      IsProjectGpxKey(`Model/Current/${projectId}/${modelId}.gpx`, projectId),
    ).toBe(true);
    expect(
      IsProjectGpxKey(`Model/Current/${otherId}/${modelId}.gpx`, projectId),
    ).toBe(false);
    expect(
      IsProjectGpxKey(`Model/Current/${projectId}/route.json`, projectId),
    ).toBe(false);

    expect(
      IsProjectPlateKey(
        `Model/Current/${projectId}/plate/0123456789abcdef-plate-text.stl`,
        projectId,
      ),
    ).toBe(true);
    expect(
      IsProjectPlateKey(
        `Model/Current/${projectId}/plate/0123456789abcdef-other.stl`,
        projectId,
      ),
    ).toBe(false);
    expect(
      IsProjectPlateKey(
        `Model/Current/${otherId}/plate/0123456789abcdef-plate.3mf`,
        projectId,
      ),
    ).toBe(false);
  });
});

import { RpcException } from '@nestjs/microservices';
import {
  CheckDeleteModelHistoryPayload,
  CheckDeletePayload,
  CheckListPayload,
  CheckMigrateLocalPayload,
  CheckRegisterPayload,
  CheckVars,
} from './file-payload-validation.js';

const projectId = 'f5bc192c-f9c7-4998-bb90-cc35cb79d7d1';
const runId = '9b6de343-ae3b-4630-bcb6-d1ad6c3e8407';

/**
 * The `{ code, details }` of the RpcException a check throws.
 */
function ErrorOf(check: () => unknown): { code: string; details: unknown } {
  try {
    check();
  } catch (error) {
    expect(error).toBeInstanceOf(RpcException);

    return (error as RpcException).getError() as {
      code: string;
      details: unknown;
    };
  }

  throw new Error('expected the check to throw');
}

describe('CheckVars', () => {
  it('accepts known variables with uuids', () => {
    expect(CheckVars({ projectId })).toEqual({ projectId });
    expect(CheckVars(undefined)).toEqual({});
  });

  it('rejects unknown variables and values that are not uuids', () => {
    expect(ErrorOf(() => CheckVars({ userId: projectId })).code).toBe(
      'INVALID_PAYLOAD',
    );
    expect(ErrorOf(() => CheckVars({ projectId: '../x' })).details).toEqual({
      field: 'vars.projectId',
    });
  });
});

describe('CheckDeletePayload', () => {
  it('takes exactly one of fileId and key', () => {
    expect(CheckDeletePayload({ fileId: projectId })).toEqual({
      fileId: projectId,
    });
    expect(CheckDeletePayload({ key: 'Base/bases/a.stl' })).toEqual({
      key: 'Base/bases/a.stl',
    });
    expect(ErrorOf(() => CheckDeletePayload({})).code).toBe('INVALID_PAYLOAD');
    expect(
      ErrorOf(() =>
        CheckDeletePayload({ fileId: projectId, key: 'Base/bases/a.stl' }),
      ).code,
    ).toBe('INVALID_PAYLOAD');
    expect(ErrorOf(() => CheckDeletePayload({ key: '../a.stl' })).code).toBe(
      'INVALID_PAYLOAD',
    );
  });
});

describe('CheckDeleteModelHistoryPayload', () => {
  it('takes a project id and a model id, both uuids', () => {
    expect(
      CheckDeleteModelHistoryPayload({ projectId, modelId: runId }),
    ).toEqual({ projectId, modelId: runId });
    expect(
      ErrorOf(() => CheckDeleteModelHistoryPayload({ projectId })).details,
    ).toEqual({ field: 'modelId' });
    expect(
      ErrorOf(() =>
        CheckDeleteModelHistoryPayload({ projectId: '../x', modelId: runId }),
      ).details,
    ).toEqual({ field: 'projectId' });
  });
});

describe('CheckListPayload', () => {
  it('checks the prefix and maxKeys', () => {
    expect(CheckListPayload({ prefix: 'Model/Current/' })).toEqual({
      prefix: 'Model/Current/',
      continuationToken: undefined,
      maxKeys: undefined,
    });
    expect(
      ErrorOf(() => CheckListPayload({ prefix: 'Base/', maxKeys: 0 })).details,
    ).toEqual({ field: 'maxKeys' });
  });
});

describe('CheckRegisterPayload', () => {
  it('rejects a checksum that is not a lowercase SHA-256 hex', () => {
    expect(
      ErrorOf(() =>
        CheckRegisterPayload({
          docsTypeCode: 'GPX',
          key: 'Model/Current/a.gpx',
          checksum: 'ABC',
        }),
      ).details,
    ).toEqual({ field: 'checksum' });
  });
});

describe('CheckMigrateLocalPayload', () => {
  it('accepts a full payload', () => {
    expect(
      CheckMigrateLocalPayload({
        runId,
        sourcePath: 'gpx/a7270246-be93-4bd0-b56d-db8f6b1daf67.gpx',
        docsTypeCode: 'GPX',
        vars: { projectId },
        fileName: 'a.gpx',
        originalName: 'คูเมือง.gpx',
      }),
    ).toMatchObject({ runId, docsTypeCode: 'GPX', originalName: 'คูเมือง.gpx' });
  });

  it('rejects an unsafe source path and a missing file name', () => {
    expect(
      ErrorOf(() =>
        CheckMigrateLocalPayload({
          runId,
          sourcePath: '../db/projects.json',
          docsTypeCode: 'GPX',
          vars: {},
          fileName: 'a.gpx',
        }),
      ).details,
    ).toEqual({ field: 'sourcePath' });
    expect(
      ErrorOf(() =>
        CheckMigrateLocalPayload({
          runId,
          sourcePath: 'gpx/a.gpx',
          docsTypeCode: 'GPX',
          vars: {},
        }),
      ).details,
    ).toEqual({ field: 'fileName' });
  });
});

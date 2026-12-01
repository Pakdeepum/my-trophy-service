import type { ConfigService } from '@nestjs/config';
import type { FileClientService } from '@app/common';
import type {
  DeleteModelHistoryPayload,
  DeleteModelHistoryResult,
} from '@app/contracts';
import type {
  HistoryModel,
  ModelRepository,
} from '../persistence/model-repository.js';
import {
  ModelCleanupService,
  MsUntilNextDailyRun,
  ReadDryRun,
  ReadRetentionDays,
} from './model-cleanup.service.js';

const projectId = '6f1e2d3c-4b5a-4c6d-8e7f-001122334455';
const now = new Date('2026-12-10T05:00:00.000Z');

/**
 * A model in history since `movedAt`.
 */
function History(id: string, movedAt: string): HistoryModel {
  return { id, projectId, fileCount: 9, bytes: 1000, movedAt };
}

/**
 * The parts of the repository the job uses: the models in history and the
 * ids marked expired.
 */
class FakeRepository {
  models: HistoryModel[] = [];
  expired: string[] = [];
  cutoffs: Date[] = [];
  failExpire = false;

  /**
   * The models moved before the cutoff.
   */
  FindHistoryOlderThan(cutoff: Date): Promise<HistoryModel[]> {
    this.cutoffs.push(cutoff);

    return Promise.resolve(
      this.models.filter(
        (model) =>
          new Date(model.movedAt) < cutoff && !this.expired.includes(model.id),
      ),
    );
  }

  /**
   * Remember the expired id, or fail.
   */
  Expire(id: string): Promise<void> {
    if (this.failExpire) {
      return Promise.reject(new Error('database down'));
    }

    this.expired.push(id);

    return Promise.resolve();
  }
}

/**
 * file-service: remembers the deletes, fails for the ids in `failing`.
 */
class FakeFileClient {
  deleted: string[] = [];
  failing = new Set<string>();

  /**
   * Delete a model's history folder.
   */
  DeleteModelHistory(
    payload: DeleteModelHistoryPayload,
  ): Promise<DeleteModelHistoryResult> {
    if (this.failing.has(payload.modelId)) {
      return Promise.reject(new Error('R2 down'));
    }

    this.deleted.push(payload.modelId);

    return Promise.resolve({
      prefix: `Model/History/${payload.projectId}/${payload.modelId}/`,
      objectCount: 10,
      bytes: 1200,
      fileCount: 9,
    });
  }
}

/**
 * The job with fakes and the given env values.
 */
function CreateJob(env: Record<string, string>): {
  job: ModelCleanupService;
  repository: FakeRepository;
  files: FakeFileClient;
} {
  const repository = new FakeRepository();
  const files = new FakeFileClient();
  const configService = {
    get: (key: string) => env[key],
  } as unknown as ConfigService;
  const job = new ModelCleanupService(
    repository as unknown as ModelRepository,
    files as unknown as FileClientService,
    configService,
  );

  return { job, repository, files };
}

describe('ReadRetentionDays', () => {
  it.each([
    [undefined, 3],
    ['', 3],
    ['3', 3],
    [' 7 ', 7],
    ['1', 1],
    ['0', 3],
    ['-2', 3],
    ['2.5', 3],
    ['abc', 3],
  ])('reads %j as %i', (raw, days) => {
    expect(ReadRetentionDays(raw)).toBe(days);
  });
});

describe('ReadDryRun', () => {
  it.each([
    [undefined, true],
    ['', true],
    ['true', true],
    ['no', true],
    ['false', false],
    [' FALSE ', false],
  ])('reads %j as %s', (raw, dryRun) => {
    expect(ReadDryRun(raw)).toBe(dryRun);
  });
});

describe('MsUntilNextDailyRun', () => {
  it('waits for 20:00 UTC (03:00 Bangkok) the same day', () => {
    expect(MsUntilNextDailyRun(new Date('2026-12-10T19:00:00.000Z'))).toBe(
      60 * 60 * 1000,
    );
  });

  it('waits for the next day once 20:00 UTC passed', () => {
    expect(MsUntilNextDailyRun(new Date('2026-12-10T20:00:00.000Z'))).toBe(
      24 * 60 * 60 * 1000,
    );
    expect(MsUntilNextDailyRun(new Date('2026-12-10T21:30:00.000Z'))).toBe(
      22.5 * 60 * 60 * 1000,
    );
  });
});

describe('ModelCleanupService', () => {
  it('uses a cutoff of the retention days before now', async () => {
    const { job, repository } = CreateJob({
      MODEL_HISTORY_RETENTION_DAYS: '3',
    });

    await job.Run(now);

    expect(repository.cutoffs[0].toISOString()).toBe(
      '2026-12-07T05:00:00.000Z',
    );
  });

  it('only logs in a dry run (the default)', async () => {
    const { job, repository, files } = CreateJob({});

    repository.models = [
      History('a', '2026-12-01T00:00:00.000Z'),
      History('b', '2026-12-09T00:00:00.000Z'),
    ];

    const summary = await job.Run(now);

    expect(summary).toMatchObject({
      dryRun: true,
      retentionDays: 3,
      found: 1,
      expired: 0,
      objectCount: 9,
      bytes: 1000,
    });
    expect(files.deleted).toEqual([]);
    expect(repository.expired).toEqual([]);
  });

  it('deletes the files, then marks the model expired', async () => {
    const { job, repository, files } = CreateJob({
      MODEL_CLEANUP_DRY_RUN: 'false',
    });

    repository.models = [
      History('a', '2026-12-01T00:00:00.000Z'),
      History('b', '2026-12-02T00:00:00.000Z'),
      History('c', '2026-12-09T00:00:00.000Z'),
    ];

    const summary = await job.Run(now);

    expect(files.deleted).toEqual(['a', 'b']);
    expect(repository.expired).toEqual(['a', 'b']);
    expect(summary).toMatchObject({
      dryRun: false,
      found: 2,
      expired: 2,
      failed: 0,
      objectCount: 20,
      bytes: 2400,
    });
  });

  it('keeps a model whose delete failed for the next run', async () => {
    const { job, repository, files } = CreateJob({
      MODEL_CLEANUP_DRY_RUN: 'false',
    });

    repository.models = [
      History('a', '2026-12-01T00:00:00.000Z'),
      History('b', '2026-12-01T00:00:00.000Z'),
    ];
    files.failing.add('a');

    const first = await job.Run(now);

    expect(first).toMatchObject({ found: 2, expired: 1, failed: 1 });
    expect(repository.expired).toEqual(['b']);

    files.failing.clear();

    const second = await job.Run(now);

    expect(second).toMatchObject({ found: 1, expired: 1, failed: 0 });
    expect(repository.expired).toEqual(['b', 'a']);
  });

  it('finds the model again when its status update failed', async () => {
    const { job, repository, files } = CreateJob({
      MODEL_CLEANUP_DRY_RUN: 'false',
    });

    repository.models = [History('a', '2026-12-01T00:00:00.000Z')];
    repository.failExpire = true;

    expect(await job.Run(now)).toMatchObject({ expired: 0, failed: 1 });

    repository.failExpire = false;

    expect(await job.Run(now)).toMatchObject({ expired: 1, failed: 0 });
    expect(files.deleted).toEqual(['a', 'a']);
  });

  it('skips a run while one is going on', async () => {
    const { job, repository } = CreateJob({});
    let release: () => void = () => undefined;

    repository.FindHistoryOlderThan = () =>
      new Promise((resolve) => {
        release = () => resolve([]);
      });

    const first = job.Run(now);

    expect(await job.Run(now)).toBeNull();
    release();
    expect(await first).toMatchObject({ found: 0 });
  });

  it('returns null when the models cannot be read', async () => {
    const { job, repository } = CreateJob({});

    repository.FindHistoryOlderThan = () =>
      Promise.reject(new Error('database down'));

    expect(await job.Run(now)).toBeNull();
  });
});

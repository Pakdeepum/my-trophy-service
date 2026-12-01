import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileClientService } from '@app/common';
import type {
  HistoryModel,
  ModelRepository,
} from '../persistence/model-repository.js';
import { repositoryTokens } from '../persistence/repository-tokens.js';

// Days a replaced model's files stay in `Model/History/` by default
const defaultRetentionDays = 3;

// The first run waits a little after the start, so the service is ready
const startDelayMs = 60_000;

const dayMs = 24 * 60 * 60 * 1000;

// 03:00 in Bangkok (UTC+7, no daylight saving) is 20:00 UTC
const dailyRunHourUtc = 20;

/**
 * Counts of one cleanup run.
 */
export interface ModelCleanupSummary {
  dryRun: boolean;
  retentionDays: number;
  cutoff: string;

  // Models found with all their files in history since before the cutoff
  found: number;

  // Models whose files were deleted and that became `expired`
  expired: number;
  failed: number;

  // Objects and bytes deleted (dry run: the registered files that would go)
  objectCount: number;
  bytes: number;
}

/**
 * `MODEL_HISTORY_RETENTION_DAYS`: a whole number of days, at least 1. Any
 * other value gives the default (3).
 */
export function ReadRetentionDays(raw: string | undefined): number {
  const value = Number(raw);

  if (raw === undefined || raw.trim() === '' || !Number.isInteger(value)) {
    return defaultRetentionDays;
  }

  return value >= 1 ? value : defaultRetentionDays;
}

/**
 * `MODEL_CLEANUP_DRY_RUN`: on unless it is `false`, so a missing or wrong
 * value never deletes files.
 */
export function ReadDryRun(raw: string | undefined): boolean {
  return raw?.trim().toLowerCase() !== 'false';
}

/**
 * Milliseconds from `now` to the next 03:00 Bangkok time (20:00 UTC).
 */
export function MsUntilNextDailyRun(now: Date): number {
  const next = new Date(now.getTime());

  next.setUTCHours(dailyRunHourUtc, 0, 0, 0);

  if (next.getTime() <= now.getTime()) {
    next.setUTCDate(next.getUTCDate() + 1);
  }

  return next.getTime() - now.getTime();
}

/**
 * Deletes the files of replaced models after they stayed
 * `MODEL_HISTORY_RETENTION_DAYS` in `Model/History/`, then marks the models
 * `expired` (scaling-plan 4.8). Runs one minute after the start and every
 * day at 03:00 Bangkok time. With `MODEL_CLEANUP_DRY_RUN` (on unless
 * `false`) it only logs what it would delete.
 *
 * Generation never reads `Model/History/`, so the job does not wait for
 * running generations. A model whose delete fails is found again by the
 * next run.
 */
@Injectable()
export class ModelCleanupService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(ModelCleanupService.name);
  private readonly retentionDays: number;
  private readonly dryRun: boolean;
  private readonly timers = new Set<NodeJS.Timeout>();
  private running = false;

  constructor(
    @Inject(repositoryTokens.model)
    private readonly modelRepository: ModelRepository,
    private readonly fileClientService: FileClientService,
    configService: ConfigService,
  ) {
    this.retentionDays = ReadRetentionDays(
      configService.get<string>('MODEL_HISTORY_RETENTION_DAYS'),
    );
    this.dryRun = ReadDryRun(
      configService.get<string>('MODEL_CLEANUP_DRY_RUN'),
    );
  }

  /**
   * Plan the first run after the start and the daily runs.
   */
  onApplicationBootstrap(): void {
    this.logger.log(
      `Model history cleanup: ${this.retentionDays} day(s), ${this.dryRun ? 'dry run' : 'deleting'}`,
    );
    this.Schedule(startDelayMs, false);
    this.Schedule(MsUntilNextDailyRun(new Date()), true);
  }

  /**
   * Stop the planned runs.
   */
  onModuleDestroy(): void {
    for (const timer of this.timers) {
      clearTimeout(timer);
    }

    this.timers.clear();
  }

  /**
   * One cleanup run. Returns null when a run is going on already or the
   * models could not be read. Never throws: failures are logged, and the
   * next run tries again.
   */
  async Run(now: Date = new Date()): Promise<ModelCleanupSummary | null> {
    if (this.running) {
      return null;
    }

    this.running = true;

    try {
      const cutoff = new Date(now.getTime() - this.retentionDays * dayMs);
      const models = await this.modelRepository.FindHistoryOlderThan(cutoff);
      const summary: ModelCleanupSummary = {
        dryRun: this.dryRun,
        retentionDays: this.retentionDays,
        cutoff: cutoff.toISOString(),
        found: models.length,
        expired: 0,
        failed: 0,
        objectCount: 0,
        bytes: 0,
      };

      for (const model of models) {
        if (this.dryRun) {
          this.logger.log(
            `Dry run: would delete model ${model.id} of project ${model.projectId}: ${model.fileCount} file(s), ${model.bytes} bytes, in history since ${model.movedAt}`,
          );
          summary.objectCount += model.fileCount;
          summary.bytes += model.bytes;
          continue;
        }

        await this.ExpireModel(model, summary);
      }

      this.logger.log(
        `Model history cleanup${this.dryRun ? ' (dry run)' : ''}: ${summary.found} model(s) older than ${summary.cutoff}, expired ${summary.expired}, failed ${summary.failed}, ${summary.objectCount} object(s), ${summary.bytes} bytes`,
      );

      return summary;
    } catch (error) {
      this.logger.error(
        'Model history cleanup could not read the models',
        error instanceof Error ? error.stack : JSON.stringify(error),
      );

      return null;
    } finally {
      this.running = false;
    }
  }

  /**
   * Delete one model's history files, then mark it `expired`. The files go
   * first: when the status update fails, the next run finds the model again
   * and the delete has nothing left to do.
   */
  private async ExpireModel(
    model: HistoryModel,
    summary: ModelCleanupSummary,
  ): Promise<void> {
    try {
      const deleted = await this.fileClientService.DeleteModelHistory({
        projectId: model.projectId,
        modelId: model.id,
      });

      await this.modelRepository.Expire(model.id);
      summary.expired++;
      summary.objectCount += deleted.objectCount;
      summary.bytes += deleted.bytes;
      this.logger.log(
        `Model ${model.id} of project ${model.projectId} expired: ${deleted.objectCount} object(s), ${deleted.bytes} bytes deleted`,
      );
    } catch (error) {
      summary.failed++;
      this.logger.error(
        `Cleanup of model ${model.id} failed; tried again at the next run`,
        error instanceof Error ? error.stack : JSON.stringify(error),
      );
    }
  }

  /**
   * Run after `delayMs`; a daily run plans the next one when it ends. The
   * timers do not keep the process alive.
   */
  private Schedule(delayMs: number, daily: boolean): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      void this.Run().finally(() => {
        if (daily) {
          this.Schedule(MsUntilNextDailyRun(new Date()), true);
        }
      });
    }, delayMs);

    timer.unref();
    this.timers.add(timer);
  }
}

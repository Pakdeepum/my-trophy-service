import type { ProjectView } from '@app/contracts';
import {
  GenerationRun,
  IdleGenerationProgress,
} from './generation-progress.js';

/**
 * The toggles `SetSteps` reads.
 */
function Toggles(
  buildings: boolean,
  roads: boolean,
): Pick<ProjectView, 'buildings' | 'roads'> {
  return {
    buildings: { enabled: buildings },
    roads: { enabled: roads },
  } as Pick<ProjectView, 'buildings' | 'roads'>;
}

/**
 * A promise with its resolve and reject exposed.
 */
function Deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });

  return { promise, resolve, reject };
}

/**
 * Status of every row, by name.
 */
function Statuses(run: GenerationRun): Record<string, string> {
  return Object.fromEntries(
    run.Snapshot().steps.map((step) => [step.name, step.status]),
  );
}

describe('GenerationRun', () => {
  it('shows only the rows of the features that are on', () => {
    const run = new GenerationRun();

    expect(run.Snapshot()).toEqual({ running: true, steps: [] });

    run.SetSteps(Toggles(true, true));
    expect(run.Snapshot().steps.map((step) => step.name)).toEqual([
      'map',
      'buildings',
      'roadsAndWater',
      'file',
    ]);

    run.SetSteps(Toggles(false, false));
    expect(run.Snapshot().steps.map((step) => step.name)).toEqual([
      'map',
      'water',
      'file',
    ]);
  });

  it('derives each row from its calls', async () => {
    const run = new GenerationRun();
    const grid = Deferred<string>();
    const route = Deferred<string>();
    const roads = Deferred<string>();
    const waterways = Deferred<string>();

    run.SetSteps(Toggles(false, true));
    expect(Statuses(run)).toEqual({
      map: 'pending',
      roadsAndWater: 'pending',
      file: 'pending',
    });

    const gridTask = run.Track('grid', grid.promise);
    const routeTask = run.Track('route', route.promise);
    const roadsTask = run.Track('roads', roads.promise);
    const waterwaysTask = run.Track('waterways', waterways.promise);

    grid.resolve('grid');
    waterways.resolve('waterways');
    await expect(gridTask).resolves.toBe('grid');
    await waterwaysTask;
    expect(Statuses(run)).toEqual({
      map: 'running',
      roadsAndWater: 'running',
      file: 'pending',
    });

    route.resolve('route');
    roads.resolve('roads');
    await Promise.all([routeTask, roadsTask]);
    expect(Statuses(run)).toEqual({
      map: 'done',
      roadsAndWater: 'done',
      file: 'pending',
    });

    // The file row stays running between the mesh and the save
    await run.Track('model', Promise.resolve('model'));
    expect(Statuses(run).file).toBe('running');

    await run.Track('save', Promise.resolve('save'));
    expect(Statuses(run).file).toBe('done');
  });

  it('marks the row of a failed call and passes the error on', async () => {
    const run = new GenerationRun();
    const failure = new Error('Overpass down');

    run.SetSteps(Toggles(true, false));

    await expect(run.Track('buildings', Promise.reject(failure))).rejects.toBe(
      failure,
    );
    expect(Statuses(run)).toEqual({
      map: 'pending',
      buildings: 'failed',
      water: 'pending',
      file: 'pending',
    });
  });
});

describe('IdleGenerationProgress', () => {
  it('is not running and has no rows', () => {
    expect(IdleGenerationProgress()).toEqual({ running: false, steps: [] });
  });
});

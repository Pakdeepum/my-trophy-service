import {
  generationSteps,
  type GenerationProgress,
  type GenerationStep,
  type GenerationStepStatus,
  type ProjectView,
} from '@app/contracts';

/**
 * Service calls of one generation, named as in the step timer.
 */
export type GenerationCall =
  'grid' | 'route' | 'buildings' | 'roads' | 'waterways' | 'model' | 'save';

type CallState = 'started' | 'done' | 'failed';

/**
 * The calls each checklist row waits for.
 */
const stepCalls: Record<GenerationStep, GenerationCall[]> = {
  map: ['grid', 'route'],
  buildings: ['buildings'],
  roadsAndWater: ['roads', 'waterways'],
  water: ['waterways'],
  file: ['model', 'save'],
};

/**
 * Progress when no generation runs for a project.
 */
export function IdleGenerationProgress(): GenerationProgress {
  return { running: false, steps: [] };
}

/**
 * Progress of one generation run, for the checklist the frontend polls.
 * The rows are known once the project is read (`SetSteps`); each service call
 * is wrapped with `Track`, and a row's status comes from its calls.
 */
export class GenerationRun {
  private steps: GenerationStep[] = [];
  private readonly calls = new Map<GenerationCall, CallState>();

  /**
   * Pick the rows from the project toggles: buildings only while on, and
   * the waterways together with the roads while roads are on, else alone.
   */
  SetSteps(project: Pick<ProjectView, 'buildings' | 'roads'>): void {
    this.steps = generationSteps.filter((step) => {
      if (step === 'buildings') {
        return project.buildings.enabled;
      }

      if (step === 'roadsAndWater') {
        return project.roads.enabled;
      }

      if (step === 'water') {
        return !project.roads.enabled;
      }

      return true;
    });
  }

  /**
   * Mark `call` started, then done or failed when `work` settles. Returns
   * `work`'s own result (a failure is passed on).
   */
  async Track<T>(call: GenerationCall, work: Promise<T>): Promise<T> {
    this.calls.set(call, 'started');

    try {
      const result = await work;

      this.calls.set(call, 'done');

      return result;
    } catch (error) {
      this.calls.set(call, 'failed');

      throw error;
    }
  }

  /**
   * The rows with their current status.
   */
  Snapshot(): GenerationProgress {
    return {
      running: true,
      steps: this.steps.map((name) => ({
        name,
        status: this.StepStatus(name),
      })),
    };
  }

  /**
   * Failed when any call failed, done when every call is done, running when
   * any call has started (so `file` stays running between the mesh and the
   * save), else pending.
   */
  private StepStatus(step: GenerationStep): GenerationStepStatus {
    const states = stepCalls[step].map((call) => this.calls.get(call));

    if (states.includes('failed')) {
      return 'failed';
    }

    if (states.every((state) => state === 'done')) {
      return 'done';
    }

    if (states.some((state) => state !== undefined)) {
      return 'running';
    }

    return 'pending';
  }
}

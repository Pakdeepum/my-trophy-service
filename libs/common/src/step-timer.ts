const bytesPerMb = 1024 * 1024;

/**
 * One measured step: its name, how long it took, and the resident memory of
 * the process right after it (null when memory is not tracked).
 */
export interface StepTiming {
  name: string;
  ms: number;
  rssMb: number | null;
}

/**
 * Measures the steps of a long job, for the generation logs.
 * - `Mark(name)` ends a sequential step: the time since the last mark.
 * - `Measure(name, work)` times one of several steps that run in parallel,
 *   from the call until `work` settles. It does not move the last mark.
 * With `trackMemory`, each step also records the RSS after it. RSS includes
 * the WASM heap of manifold-3d, which grows and never shrinks.
 */
export class StepTimer {
  private readonly startedAt = performance.now();
  private lastMarkAt = this.startedAt;
  private readonly steps: StepTiming[] = [];

  constructor(private readonly trackMemory = false) {}

  /**
   * End the current sequential step under `name`.
   */
  Mark(name: string): void {
    const now = performance.now();

    this.Record(name, now - this.lastMarkAt);
    this.lastMarkAt = now;
  }

  /**
   * Time a step that runs in parallel with others. The step is recorded when
   * `work` settles, also when it fails. Returns `work`'s own result.
   */
  async Measure<T>(name: string, work: Promise<T>): Promise<T> {
    const begin = performance.now();

    try {
      return await work;
    } finally {
      this.Record(name, performance.now() - begin);
    }
  }

  /**
   * Total time since the timer was created, in ms.
   */
  ElapsedMs(): number {
    return performance.now() - this.startedAt;
  }

  /**
   * One log line: every step as `name 123 ms` (plus `rss 456 MB` when memory
   * is tracked), the total, and the peak RSS of the process since it started.
   */
  Summary(): string {
    const steps = this.steps.map((step) =>
      step.rssMb === null
        ? `${step.name} ${Math.round(step.ms)} ms`
        : `${step.name} ${Math.round(step.ms)} ms (rss ${Math.round(step.rssMb)} MB)`,
    );
    const total = `total ${Math.round(this.ElapsedMs())} ms`;

    if (!this.trackMemory) {
      return [...steps, total].join(', ');
    }

    // maxRSS is in kilobytes
    const peakMb = Math.round(process.resourceUsage().maxRSS / 1024);

    return [...steps, total, `peak rss ${peakMb} MB`].join(', ');
  }

  /**
   * Store one step, with the current RSS when memory is tracked.
   */
  private Record(name: string, ms: number): void {
    this.steps.push({
      name,
      ms,
      rssMb: this.trackMemory ? process.memoryUsage.rss() / bytesPerMb : null,
    });
  }
}

/**
 * Per-step timing for project creation (#287, #331).
 *
 * Creating a project on the live platform took about 90 seconds and nobody could say which
 * step spent the time. Each step of `ProjectsService.create` now runs through a timer: every
 * step logs its own line (`project-create step database ok 1234ms`) and the create ends with
 * one summary line (`project-create timings: database=1234ms authentication=567ms ... total=1801ms`),
 * on success and on failure alike. Steps that run side by side are timed each on its own, so
 * the summary shows both the slow side and the wall time.
 */

export interface StepTiming {
  step: string;
  ms: number;
  ok: boolean;
}

export interface StepTimer {
  /** Run `fn` as the named step and record how long it took, whether it resolved or threw. */
  step<T>(name: string, fn: () => Promise<T> | T): Promise<T>;
  /** The steps finished so far, in the order they finished. */
  timings(): StepTiming[];
  /** Milliseconds since the timer was created. */
  elapsed(): number;
  /** One line: `<label>: a=12ms b=40ms(failed) total=52ms`. */
  summary(label?: string): string;
}

/** Formats recorded timings as one log line. Pure. */
export function formatStepTimings(label: string, timings: StepTiming[], totalMs: number): string {
  const parts = timings.map((t) => `${t.step}=${Math.round(t.ms)}ms${t.ok ? '' : '(failed)'}`);
  parts.push(`total=${Math.round(totalMs)}ms`);
  return `${label}: ${parts.join(' ')}`;
}

/**
 * A step timer. `now` is injectable so tests control the clock; `onStep` receives every
 * finished step (the service logs it).
 */
export function timeSteps(
  opts: { now?: () => number; onStep?: (timing: StepTiming) => void } = {},
): StepTimer {
  const now = opts.now ?? (() => Date.now());
  const started = now();
  const done: StepTiming[] = [];
  const record = (timing: StepTiming) => {
    done.push(timing);
    try {
      opts.onStep?.(timing);
    } catch {
      // A logging failure never fails the step.
    }
  };
  return {
    async step<T>(name: string, fn: () => Promise<T> | T): Promise<T> {
      const t0 = now();
      try {
        const out = await fn();
        record({ step: name, ms: now() - t0, ok: true });
        return out;
      } catch (err) {
        record({ step: name, ms: now() - t0, ok: false });
        throw err;
      }
    },
    timings: () => [...done],
    elapsed: () => now() - started,
    summary: (label = 'project-create timings') => formatStepTimings(label, done, now() - started),
  };
}

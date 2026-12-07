import { formatStepTimings, timeSteps } from './project-create-timing';

function clock(...ticks: number[]) {
  let i = 0;
  return () => ticks[Math.min(i++, ticks.length - 1)];
}

describe('timeSteps', () => {
  it('records each step with its duration and ends with one summary line', async () => {
    // started=0, a: 0→120, b: 120→450, summary at 500
    const seen: string[] = [];
    const t = timeSteps({ now: clock(0, 0, 120, 120, 450, 500), onStep: (s) => seen.push(s.step) });
    await expect(t.step('a', async () => 'x')).resolves.toBe('x');
    await t.step('b', () => 1);
    expect(t.timings()).toEqual([
      { step: 'a', ms: 120, ok: true },
      { step: 'b', ms: 330, ok: true },
    ]);
    expect(seen).toEqual(['a', 'b']);
    expect(t.summary()).toBe('project-create timings: a=120ms b=330ms total=500ms');
  });

  it('records a failing step as failed and rethrows the original error', async () => {
    const t = timeSteps({ now: clock(0, 10, 25, 30) });
    const boom = new Error('keycloak down');
    await expect(t.step('authentication', async () => Promise.reject(boom))).rejects.toBe(boom);
    expect(t.timings()).toEqual([{ step: 'authentication', ms: 15, ok: false }]);
    expect(t.summary('x')).toBe('x: authentication=15ms(failed) total=30ms');
  });

  it('times steps that run side by side each on its own', async () => {
    const t = timeSteps();
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    await Promise.all([t.step('database', () => wait(30)), t.step('authentication', () => wait(5))]);
    const byName = Object.fromEntries(t.timings().map((s) => [s.step, s.ms]));
    expect(byName.database).toBeGreaterThanOrEqual(byName.authentication);
    expect(t.timings().map((s) => s.step)).toEqual(['authentication', 'database']);
  });

  it('never fails a step because the step callback threw', async () => {
    const t = timeSteps({
      onStep: () => {
        throw new Error('logger broke');
      },
    });
    await expect(t.step('a', () => 1)).resolves.toBe(1);
  });
});

describe('formatStepTimings', () => {
  it('rounds and lists the total last', () => {
    expect(formatStepTimings('l', [{ step: 's', ms: 1.6, ok: true }], 2.4)).toBe('l: s=2ms total=2ms');
    expect(formatStepTimings('l', [], 0)).toBe('l: total=0ms');
  });
});

import { describe, expect, it } from 'vitest';
import {
  isSettingUp,
  setupElapsedSeconds,
  setupFailed,
  setupProgressLabel,
  setupSteps,
  showsSetupView,
  stepStateLabel,
} from '../project-provisioning';

const p = (states: Array<'pending' | 'running' | 'done' | 'failed'>, startedAt: string | null = '2026-12-07T10:00:00.000Z') => ({
  status: 'PROVISIONING',
  startedAt,
  finishedAt: null,
  error: null,
  steps: (['database', 'authentication', 'api'] as const).map((key, i) => ({ key, label: key, state: states[i] })),
});

describe('project setup view (#331)', () => {
  it('knows which statuses show the setup view', () => {
    expect(isSettingUp('PROVISIONING')).toBe(true);
    expect(setupFailed('FAILED')).toBe(true);
    expect(showsSetupView('ACTIVE')).toBe(false);
    expect(showsSetupView('PAUSED')).toBe(false);
    expect(showsSetupView(undefined)).toBe(false);
    expect(showsSetupView('FAILED')).toBe(true);
  });

  it('lists the three steps with descriptions, also without data', () => {
    expect(setupSteps(null).map((s) => s.key)).toEqual(['database', 'authentication', 'api']);
    expect(setupSteps(null).every((s) => s.state === 'pending' && s.description)).toBe(true);
    expect(setupSteps(p(['done', 'running', 'pending']))[1].state).toBe('running');
  });

  it('counts finished steps', () => {
    expect(setupProgressLabel(p(['done', 'done', 'running']))).toBe('2 of 3 steps done');
    expect(setupProgressLabel(undefined)).toBe('0 of 3 steps done');
  });

  it('labels step states', () => {
    expect(stepStateLabel('running')).toBe('In progress');
    expect(stepStateLabel('pending')).toBe('Waiting');
    expect(stepStateLabel('failed')).toBe('Failed');
  });

  it('computes elapsed seconds from the start', () => {
    const start = Date.parse('2026-12-07T10:00:00.000Z');
    expect(setupElapsedSeconds(p(['running', 'running', 'pending']), start + 12_500)).toBe(12);
    expect(setupElapsedSeconds(p(['running', 'running', 'pending']), start - 1000)).toBe(0);
    expect(setupElapsedSeconds(p(['pending', 'pending', 'pending'], null), start)).toBeNull();
  });
});

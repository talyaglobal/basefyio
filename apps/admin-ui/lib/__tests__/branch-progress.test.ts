import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import branches from '../../messages/en/branches.json';
import { branchRowState, branchSetupLabel, secondsSince } from '../branch-progress';

describe('branch row state (#178, #297)', () => {
  it('puts the setup before the copy', () => {
    expect(branchRowState({ status: 'PROVISIONING', syncStatus: 'pending' })).toBe('setting-up');
    expect(branchRowState({ status: 'FAILED', syncStatus: 'failed' })).toBe('setup-failed');
    // A FAILED row whose copy status was never updated is still a failed setup, never "Copying".
    expect(branchRowState({ status: 'FAILED', syncStatus: 'pending' })).toBe('setup-failed');
    expect(branchRowState({ status: 'ACTIVE', syncStatus: 'pending' })).toBe('copying');
    expect(branchRowState({ status: 'ACTIVE', syncStatus: 'failed' })).toBe('copy-failed');
    expect(branchRowState({ status: 'ACTIVE', syncStatus: 'partial' })).toBe('partial');
    expect(branchRowState({ status: 'ACTIVE', syncStatus: 'ready' })).toBe('ready');
    expect(branchRowState({ status: 'PAUSED', syncStatus: null })).toBe('ready');
  });
});

const t = createTranslator({ locale: 'en', messages: { branches }, namespace: 'branches.progress' });

describe('branch setup label (#297)', () => {
  const steps = (db: string, auth: string) => [
    { label: 'Database', state: db },
    { label: 'Authentication', state: auth },
    { label: 'API', state: 'pending' },
  ];

  it('names the steps the server reports running, with the time so far', () => {
    expect(branchSetupLabel(steps('running', 'running'), 12, t)).toBe('Setting up database and authentication… 12s');
    expect(branchSetupLabel(steps('done', 'running'), 30, t)).toBe('Setting up authentication… 30s');
    expect(branchSetupLabel(undefined, 0, t)).toBe('Starting setup… 0s');
  });

  it('says when a slow setup will be stopped instead of spinning on', () => {
    expect(branchSetupLabel(steps('running', 'done'), 120, t)).toMatch(/slower than usual; it is marked failed if not done in 3 min/);
    expect(branchSetupLabel(steps('running', 'done'), 301, t)).toMatch(/past the limit/);
  });

  it('counts seconds from an ISO time', () => {
    expect(secondsSince('2026-12-19T10:00:00.000Z', Date.parse('2026-12-19T10:01:05.500Z'))).toBe(65);
    expect(secondsSince(null, Date.now())).toBe(0);
    expect(secondsSince('2026-12-19T10:00:10.000Z', Date.parse('2026-12-19T10:00:00.000Z'))).toBe(0);
  });
});

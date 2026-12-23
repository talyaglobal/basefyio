import { describe, expect, it } from 'vitest';
import { lastRuns } from './logs.js';

describe('basefyio logs', () => {
  it('shows the newest runs, the latest one last', () => {
    const run = (id: string) => ({ id, query: 'select 1', rowCount: 1, duration: 2, error: null, createdAt: '2026-01-01T00:00:00Z' });
    expect(lastRuns(['c', 'b', 'a'].map(run), 2).map((r) => r.id)).toEqual(['b', 'c']);
  });
});

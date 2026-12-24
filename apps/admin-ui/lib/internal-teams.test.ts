import { describe, expect, it } from 'vitest';
import { hasInternal } from './internal-teams';

describe('hasInternal', () => {
  it('is false when nothing is marked internal', () => {
    expect(hasInternal(undefined)).toBe(false);
    expect(hasInternal({ teams: 0, projects: 0, payingSubscriptions: 0 })).toBe(false);
  });

  it('is true for an internal organization or project', () => {
    expect(hasInternal({ teams: 1, projects: 0 })).toBe(true);
    expect(hasInternal({ teams: 0, projects: 2 })).toBe(true);
  });
});

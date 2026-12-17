import { describe, expect, it } from 'vitest';
import { internalLine } from './internal-teams';

describe('internalLine', () => {
  it('is hidden when nothing is marked internal', () => {
    expect(internalLine(undefined)).toBeNull();
    expect(internalLine({ teams: 0, projects: 0, payingSubscriptions: 0 })).toBeNull();
  });

  it('names organizations, projects and priced subscriptions', () => {
    expect(internalLine({ teams: 2, projects: 5, payingSubscriptions: 1 })).toBe(
      'Internal (excluded from KPIs): 2 organizations · 5 projects · 1 priced subscription',
    );
  });

  it('uses the singular and skips a zero subscription count', () => {
    expect(internalLine({ teams: 1, projects: 1, payingSubscriptions: 0 })).toBe('Internal (excluded from KPIs): 1 organization · 1 project');
  });
});

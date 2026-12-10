import { describe, expect, it } from 'vitest';
import { followActiveTeam } from '@/lib/view-team';

describe('followActiveTeam', () => {
  it('moves a single-team view with the active team', () => {
    expect(followActiveTeam('a', 'b')).toBe('b');
  });

  it('leaves the all-teams view alone', () => {
    expect(followActiveTeam('all', 'b')).toBe('all');
  });

  it('waits until the active team is known', () => {
    expect(followActiveTeam('a', '')).toBe('a');
  });
});

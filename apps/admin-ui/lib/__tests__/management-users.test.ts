import { describe, expect, it } from 'vitest';
import { signInStateNotice } from '../management-users';

describe('signInStateNotice (#383)', () => {
  it('says nothing when every row is known', () => {
    expect(signInStateNotice(0)).toBeNull();
    expect(signInStateNotice(undefined)).toBeNull();
  });

  it('names how many rows show as Unknown', () => {
    expect(signInStateNotice(1)).toBe(
      'The sign-in state of 1 user could not be read right now; it shows as Unknown. Reload the page to try again.',
    );
    expect(signInStateNotice(7)).toContain('7 users could not be read right now; they show as Unknown.');
  });
});

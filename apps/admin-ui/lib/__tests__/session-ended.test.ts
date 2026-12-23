import { describe, expect, it } from 'vitest';
import { SESSION_ENDED_CODE, isSessionEndedError, sessionEndedError, signInHref } from '../session-ended';

describe('session ended (feedback #620)', () => {
  it('raises a clear error that is not a bare "Unauthorized"', () => {
    const err = sessionEndedError();
    expect(err.message).not.toBe('Unauthorized');
    expect(err.message).toMatch(/Sign in again/);
    expect(err.status).toBe(401);
    expect(err.code).toBe(SESSION_ENDED_CODE);
    expect(isSessionEndedError(err)).toBe(true);
    expect(isSessionEndedError(new Error('Unauthorized'))).toBe(false);
  });

  it('builds a sign-in link that returns to the current page', () => {
    expect(signInHref('/dashboard/projects/a/data', '?open=t')).toBe('/login?next=%2Fdashboard%2Fprojects%2Fa%2Fdata%3Fopen%3Dt');
  });
});

import { describe, expect, it } from 'vitest';
import { classifyCliStateError } from './cli-authorize-error';
import { sessionEndedError } from './session-ended';
import { NETWORK_ERROR_MESSAGE } from './network-error';
import { REQUEST_TIMED_OUT_MESSAGE } from './api';

const httpError = (status: number, message = `Request failed: ${status}`) =>
  Object.assign(new Error(message), { status });

describe('CLI grant page: which failures sign the user in again', () => {
  it('a rejected refresh or a 401 with a fresh token re-logins', () => {
    expect(classifyCliStateError(new Error('Session expired'))).toBe('relogin');
    expect(classifyCliStateError(new Error('Unauthorized'))).toBe('relogin');
    expect(classifyCliStateError(httpError(401))).toBe('relogin');
    expect(classifyCliStateError(sessionEndedError())).toBe('relogin');
  });

  it('an unknown or expired CLI link keeps the session', () => {
    expect(classifyCliStateError(httpError(404, 'CLI session not found or expired'))).toBe('expired');
    expect(classifyCliStateError(httpError(400, 'state is required'))).toBe('expired');
    expect(classifyCliStateError({ code: 'CLI_SESSION_EXPIRED', message: 'CLI session not found or expired' })).toBe('expired');
  });

  it('5xx, timeouts, network errors and an unreachable refresh keep the session and offer a retry', () => {
    expect(classifyCliStateError(httpError(502))).toBe('retry');
    expect(classifyCliStateError(httpError(503))).toBe('retry');
    expect(classifyCliStateError(httpError(429))).toBe('retry');
    expect(classifyCliStateError(new Error(REQUEST_TIMED_OUT_MESSAGE))).toBe('retry');
    expect(classifyCliStateError(Object.assign(new Error(NETWORK_ERROR_MESSAGE), { isNetworkError: true }))).toBe('retry');
    expect(classifyCliStateError(new Error('Connection issue while refreshing session. Please retry.'))).toBe('retry');
    expect(classifyCliStateError(undefined)).toBe('retry');
  });

  it('an error that merely says "Unauthorized" with a non-401 status is not a sign-out', () => {
    expect(classifyCliStateError(httpError(500, 'Unauthorized'))).toBe('retry');
  });
});

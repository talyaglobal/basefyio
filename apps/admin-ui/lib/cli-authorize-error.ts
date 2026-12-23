/**
 * What the CLI grant page does when it cannot read the CLI link (owner rule: a transient
 * failure never signs anyone out).
 *
 * - `relogin`: the dashboard session is gone: the refresh token was rejected, or the API still
 *   answered 401 with a freshly refreshed token, or no session was left. Sign in again and come back.
 * - `expired`: the API answered and the CLI link itself is unknown or expired (404/400 and the
 *   like). The session is kept; the user starts `basefyio login` again.
 * - `retry`: anything else (5xx, timeout, network, a refresh that could not reach the server).
 *   The session is kept and the page offers a retry.
 */
export type CliStateFailure = 'relogin' | 'expired' | 'retry';

/** Messages `request()` in lib/api.ts ends with after the refresh was rejected or a fresh token got 401. */
const SESSION_GONE_MESSAGES = new Set(['Session expired', 'Unauthorized']);

export function classifyCliStateError(err: unknown): CliStateFailure {
  const e = (err ?? {}) as { status?: unknown; message?: unknown; code?: unknown };
  const status = typeof e.status === 'number' ? e.status : undefined;
  if (e.code === 'CLI_SESSION_EXPIRED') return 'expired';
  if (status === 401) return 'relogin';
  if (status === undefined && typeof e.message === 'string' && SESSION_GONE_MESSAGES.has(e.message)) {
    return 'relogin';
  }
  if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429) return 'expired';
  return 'retry';
}

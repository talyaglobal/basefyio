/**
 * What kind of session the CLI holds.
 *
 * Since 2.4.3 `basefyio login` asks for an offline session of its own (a
 * Keycloak refresh token of type "Offline"): it does not end when the user
 * signs out of the dashboard and stays valid while the CLI is used at least
 * once every 30 days. When the server cannot give one, the CLI holds the
 * dashboard session's tokens, as earlier versions always did ("shared").
 */
export type SessionKind = 'offline' | 'shared' | 'unknown';

/** Reads the `typ` claim of a refresh token without verifying it (the server verifies). */
export function sessionKind(refreshToken: string | undefined | null): SessionKind {
  if (!refreshToken) return 'unknown';
  try {
    const [, payloadB64] = refreshToken.split('.');
    if (!payloadB64) return 'unknown';
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as { typ?: unknown };
    if (payload.typ === 'Offline') return 'offline';
    if (payload.typ === 'Refresh') return 'shared';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Ends the CLI's own session on the server. Only an offline session is the
 * CLI's alone: a shared one is the dashboard session, and ending it would sign
 * the user out of the dashboard too, so it is left alone. Never throws: a
 * local logout must work offline. Returns whether the server was asked.
 */
export async function revokeCliSession(
  refreshToken: string | undefined | null,
  post: (path: string, body: { refreshToken: string }) => Promise<unknown>,
): Promise<boolean> {
  if (!refreshToken || sessionKind(refreshToken) !== 'offline') return false;
  try {
    await post('/api/auth/logout', { refreshToken });
    return true;
  } catch {
    return false;
  }
}

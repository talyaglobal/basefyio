/**
 * Access tokens of signed-out sessions (#445).
 *
 * A project's access tokens are JWTs checked by signature, so a token stayed usable on the REST
 * API and for new realtime streams until it expired (30 minutes) although the user had signed
 * out and Keycloak had ended the session. Sign-out now records what it ended, and the API-key
 * guard refuses a token that belongs to it:
 *
 * - one session (`sid` / `session_state` claim): every token of that session;
 * - every session of a user (global sign-out): every token of the user issued up to that moment.
 *
 * Entries live on the durable Redis (never evicted) and expire after {@link REVOCATION_TTL_SECONDS},
 * well past any access-token lifetime. A Redis failure does not refuse requests: the signature
 * and expiry checks still apply, as before.
 */
export const REVOCATION_TTL_SECONDS = 24 * 60 * 60;

export interface RevocationStore {
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  mget(...keys: string[]): Promise<(string | null)[]>;
}

const sidKey = (realm: string, sid: string) => `bf:revoked:sid:${realm}:${sid}`;
const subKey = (realm: string, sub: string) => `bf:revoked:sub:${realm}:${sub}`;

/** The session id a realm puts in its access tokens. */
export function sessionIdOf(claims: Record<string, unknown>): string | null {
  const sid = claims.sid ?? claims.session_state;
  return typeof sid === 'string' && sid ? sid : null;
}

export async function revokeSessions(store: RevocationStore, realm: string, sids: string[]): Promise<void> {
  await Promise.all(sids.filter(Boolean).map((sid) => store.set(sidKey(realm, sid), '1', REVOCATION_TTL_SECONDS)));
}

/** Every token of `sub` issued up to now stops working. */
export async function revokeUser(store: RevocationStore, realm: string, sub: string, now = Date.now()): Promise<void> {
  await store.set(subKey(realm, sub), String(now), REVOCATION_TTL_SECONDS);
}

/** Whether these verified claims belong to a session or a sign-out recorded above. */
export async function isRevoked(store: RevocationStore, realm: string, claims: Record<string, unknown>): Promise<boolean> {
  const sid = sessionIdOf(claims);
  const sub = typeof claims.sub === 'string' ? claims.sub : null;
  if (!sid && !sub) return false;
  const [bySid, bySub] = await store.mget(sid ? sidKey(realm, sid) : '-', sub ? subKey(realm, sub) : '-');
  if (sid && bySid) return true;
  if (sub && bySub) {
    const cutoff = Number(bySub);
    const iat = typeof claims.iat === 'number' ? claims.iat * 1000 : NaN;
    // A token without iat cannot prove it is newer than the sign-out.
    if (!Number.isFinite(iat) || (Number.isFinite(cutoff) && iat <= cutoff)) return true;
  }
  return false;
}

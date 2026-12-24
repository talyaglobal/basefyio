/**
 * Dashboard access tokens of ended sessions (SEC-61).
 *
 * Dashboard (master realm) access tokens are JWTs checked by signature and live as long as the
 * realm's access-token lifespan (30 minutes and more). Ending a session in Keycloak stops its
 * refresh, not the access tokens already issued. When the API ends sessions (password change,
 * reset, "Sign out of all devices") it records here which ones, and JwtStrategy refuses a token
 * that belongs to one of them:
 *
 * - a token with a session id (`sid` / `session_state`): refused when that session was ended.
 *   This alone decides, so a sign-in made right after (a new session, even in the same second)
 *   is accepted and a kept session is never touched;
 * - a token without a session id: refused when it was issued in an earlier second than an
 *   "every session ended" record for its user.
 *
 * Entries live on the durable Redis and expire after the longest access-token lifetime plus a
 * margin. Reading is one GET per request; a Redis failure or a slow answer admits the token (the
 * signature and expiry checks still apply), so Redis trouble never signs anyone out.
 *
 * Project realms have their own records (session-revocation.ts); the keys do not overlap.
 */
import { randomUUID } from 'crypto';
import { sessionIdOf } from './session-revocation';

export interface PlatformRevocationWriter {
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export interface PlatformRevocationReader {
  get(key: string): Promise<string | null>;
}

/** Margin on top of the access-token lifetime, for clock skew and tokens issued while ending. */
export const PLATFORM_REVOCATION_MARGIN_SECONDS = 300;
/** Used when the lifetime cannot be read: longer than any lifetime this platform sets. */
export const PLATFORM_REVOCATION_FALLBACK_TTL_SECONDS = 24 * 60 * 60;

const sidKey = (sid: string) => `bf:revoked:platform:sid:${sid}`;
const subKey = (sub: string) => `bf:revoked:platform:sub:${sub}`;

/** How long a record must live: the longest access-token lifetime plus the margin. */
export function platformRevocationTtlSeconds(lifespansSeconds: Array<number | null | undefined>): number {
  const valid = lifespansSeconds.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0);
  if (!valid.length) return PLATFORM_REVOCATION_FALLBACK_TTL_SECONDS;
  return Math.max(...valid) + PLATFORM_REVOCATION_MARGIN_SECONDS;
}

/**
 * Record ended sessions. With `allOfUser`, tokens of that user without a session id issued in an
 * earlier second than `nowSeconds` are refused as well.
 */
export async function recordEndedPlatformSessions(
  store: PlatformRevocationWriter,
  sids: string[],
  ttlSeconds: number,
  allOfUser?: { sub: string; nowSeconds: number },
): Promise<void> {
  const writes = [...new Set(sids.filter(Boolean))].map((sid) => store.set(sidKey(sid), '1', ttlSeconds));
  if (allOfUser?.sub) writes.push(store.set(subKey(allOfUser.sub), String(allOfUser.nowSeconds), ttlSeconds));
  await Promise.all(writes);
}

/**
 * Records one session before it is ended. The answer takes that record back, for a session that lives on after all, but
 * only when this call made it and nobody has recorded the session since: a record of someone else stays.
 */
export async function refusePlatformSession(
  store: { claim(key: string, value: string, ttlSeconds: number): Promise<boolean>; release(key: string, value: string): Promise<void> },
  sid: string,
  ttlSeconds: number,
): Promise<() => Promise<void>> {
  const mine = randomUUID();
  const isNew = await store.claim(sidKey(sid), mine, ttlSeconds);
  return async () => {
    if (isNew) await store.release(sidKey(sid), mine);
  };
}

/** Whether these verified dashboard-token claims belong to an ended session. One GET. */
export async function isPlatformTokenRevoked(
  store: PlatformRevocationReader,
  claims: Record<string, unknown>,
): Promise<boolean> {
  const sid = sessionIdOf(claims);
  if (sid) return !!(await store.get(sidKey(sid)));
  const sub = typeof claims.sub === 'string' && claims.sub ? claims.sub : null;
  if (!sub) return false;
  const cutoff = Number(await store.get(subKey(sub)));
  if (!Number.isFinite(cutoff) || cutoff <= 0) return false;
  const iat = typeof claims.iat === 'number' ? claims.iat : NaN;
  // A token without iat cannot show it is newer than the record.
  return !Number.isFinite(iat) || iat < cutoff;
}

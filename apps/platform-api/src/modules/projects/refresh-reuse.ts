import { createHash } from 'crypto';
import { decodeJwtPayload } from './gotrue-shapes';

/**
 * Refresh-token reuse on projects with single-use refresh tokens (#445).
 *
 * Keycloak refuses a refresh token that was already rotated ("Stale token", "Maximum allowed
 * refresh token reuse exceeded") but leaves its session alive, so a stolen token that loses the
 * race to the owner is merely refused, and two tabs refreshing the same token at once lose one
 * of them. Here, as GoTrue does:
 *
 * - **Grace window.** The pair a token was rotated into is kept for {@link REFRESH_REUSE_GRACE_SECONDS};
 *   the same token presented again inside the window gets that same pair (no new tokens).
 * - **Reuse after the window ends the session.** The rotated token is the session's (a "family"):
 *   the Keycloak session is ended and its access tokens are refused (session revocation, #445 A).
 *
 * Only realms with single-use refresh tokens produce these errors; with reusable tokens nothing
 * here runs. A Redis failure falls back to the plain refusal. `AUTH_REFRESH_REUSE_REVOKE=off` keeps
 * the grace window but only refuses a reused token, without ending the session.
 */
export const REFRESH_REUSE_GRACE_SECONDS = 10;
export const REFRESH_REUSE_REVOKE_ENV = 'AUTH_REFRESH_REUSE_REVOKE';

export interface RefreshPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  idToken?: string;
}

/** The Redis calls this needs (ioredis-shaped). */
export interface ReuseStore {
  set(key: string, value: string, ex: 'EX', ttl: number, nx?: 'NX'): Promise<unknown>;
  get(key: string): Promise<string | null>;
}

export interface ReuseDeps {
  store: ReuseStore | null;
  /** Ends the Keycloak session and records it as signed out. */
  endSession: (sid: string) => Promise<void>;
  revokeOnReuse: boolean;
  warn: (msg: string) => void;
  /** Waits between looks for the pair a concurrent refresh is producing (tests pass 0). */
  pollMs?: number;
}

const PENDING = 'pending';

export function rotationKey(realm: string, refreshToken: string): string {
  return `bf:rt-rotated:${realm}:${createHash('sha256').update(refreshToken).digest('hex')}`;
}

/** Keycloak's answer to a refresh token that was rotated already (single-use realms only). */
export function isRefreshReuseError(err: unknown): boolean {
  const data = (err as any)?.response?.data;
  if (!data || data.error !== 'invalid_grant') return false;
  return /stale token|maximum allowed refresh token reuse exceeded/i.test(String(data.error_description ?? ''));
}

function parsePair(raw: string | null): RefreshPair | null {
  if (!raw || raw === PENDING) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v.accessToken === 'string' && typeof v.refreshToken === 'string' ? (v as RefreshPair) : null;
  } catch {
    return null;
  }
}

/**
 * Runs `call` (the Keycloak refresh) with reuse detection. Resolves to the new pair, or to the pair
 * cached by a refresh of the same token inside the grace window; otherwise rethrows `call`'s error.
 */
export async function refreshWithReuseDetection(
  realm: string,
  refreshToken: string,
  call: () => Promise<RefreshPair>,
  deps: ReuseDeps,
): Promise<RefreshPair> {
  const key = rotationKey(realm, refreshToken);
  const store = deps.store;
  // First to present this token inside the window? (null: unknown, Redis unavailable)
  let first: boolean | null = null;
  if (store) {
    try {
      first = (await store.set(key, PENDING, 'EX', REFRESH_REUSE_GRACE_SECONDS, 'NX')) === 'OK';
    } catch (err: any) {
      deps.warn(`Refresh reuse check skipped: ${err?.message ?? err}`);
    }
  }

  let pair: RefreshPair;
  try {
    pair = await call();
  } catch (err) {
    if (!store || first === null || !isRefreshReuseError(err)) throw err;
    if (!first) {
      // Another request rotated (or is rotating) this token inside the window: hand out its pair.
      const pollMs = deps.pollMs ?? 250;
      for (let i = 0; i < 12; i++) {
        const cached = parsePair(await store.get(key).catch(() => null));
        if (cached) return cached;
        if (pollMs <= 0) break;
        await new Promise((r) => setTimeout(r, pollMs));
      }
      throw err;
    }
    // Rotated before the window: a replay of an old token. End the session it belongs to.
    const claims = decodeJwtPayload(refreshToken);
    const sid = claims && typeof (claims.sid ?? claims.session_state) === 'string' ? String(claims.sid ?? claims.session_state) : null;
    if (sid && deps.revokeOnReuse) {
      deps.warn(`Refresh token reuse on realm ${realm}: ending session ${sid}`);
      await deps.endSession(sid).catch((e: any) => deps.warn(`Could not end session ${sid} after reuse: ${e?.message ?? e}`));
    } else if (sid) {
      deps.warn(`Refresh token reuse on realm ${realm}, session ${sid} (${REFRESH_REUSE_REVOKE_ENV}=off: refused only)`);
    }
    throw err;
  }

  if (store && first !== null) {
    await store.set(key, JSON.stringify(pair), 'EX', REFRESH_REUSE_GRACE_SECONDS).catch(() => undefined);
  }
  return pair;
}

import { createHash } from 'crypto';
import { decryptField, encryptField, isEncryptionEnabled } from '../../common/crypto/field-crypto';
import { decodeJwtPayload } from './gotrue-shapes';

/**
 * Refresh-token reuse on projects with single-use refresh tokens (#445, #543).
 *
 * Keycloak itself punishes a second use of a refresh token: it answers "Stale token" or
 * "Maximum allowed refresh token reuse exceeded" AND detaches the client session, so the
 * token the first use returned stops working too. A replay that reached Keycloak therefore
 * always killed the legitimate chain; before #543 the grace window below still asked Keycloak
 * and then handed out the (now dead) pair, so a replay a few seconds later answered 201 while
 * the owner's new token was refused.
 *
 * - **Concurrent refreshes only.** The first request for a token claims it in Redis
 *   (`pending`) and is the only one that asks Keycloak. A request for the same token that
 *   arrives while that call runs, or within {@link REFRESH_REUSE_GRACE_MS} after it answered,
 *   never reaches Keycloak: it gets the very same pair (idempotent, no second new token). This
 *   is for two tabs refreshing at the same moment, not for retries seconds later.
 * - **A replay after that is refused and ends the session (the whole family).** Keycloak
 *   refuses the token and detaches the client session; here the user session is ended as well
 *   and its access tokens are refused by the REST API and realtime (session revocation). Both
 *   the replayed token and every token rotated from it stop working, deliberately: the server
 *   cannot tell the thief from the owner, so the owner signs in again.
 *
 * Only realms with single-use refresh tokens produce reuse errors; with reusable tokens only the
 * de-duplication runs. A Redis failure falls back to calling Keycloak directly (its own refusal
 * still applies). `AUTH_REFRESH_REUSE_REVOKE=off` only refuses a replay, without ending the
 * session on our side (Keycloak's own detach still happens).
 */
export const REFRESH_REUSE_GRACE_MS = 2000;
/** How long a claim may stay `pending` while its Keycloak call runs. */
export const REFRESH_IN_FLIGHT_MS = 15000;
export const REFRESH_REUSE_REVOKE_ENV = 'AUTH_REFRESH_REUSE_REVOKE';

export interface RefreshPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  idToken?: string;
}

/** The Redis calls this needs (ioredis-shaped). */
export interface ReuseStore {
  set(key: string, value: string, px: 'PX', ttlMs: number, nx?: 'NX'): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<unknown>;
}

export interface ReuseDeps {
  store: ReuseStore | null;
  /** Ends the Keycloak session and records it as signed out. */
  endSession: (sid: string) => Promise<void>;
  revokeOnReuse: boolean;
  warn: (msg: string) => void;
  /** Waits between looks for the pair a concurrent refresh is producing (tests pass small values). */
  pollMs?: number;
  /** How many looks before giving up with {@link RefreshInFlightError}. */
  pollRounds?: number;
}

/**
 * A concurrent refresh of the same token is still running after the wait. Transient: the caller
 * answers 503 so the client keeps its session and retries (it then gets the cached pair).
 */
export class RefreshInFlightError extends Error {
  constructor() {
    super('A refresh of this token is still in progress');
  }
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
    const v = JSON.parse(decryptField(raw) as string);
    return v && typeof v.accessToken === 'string' && typeof v.refreshToken === 'string' ? (v as RefreshPair) : null;
  } catch {
    return null;
  }
}

/**
 * Claims the token, or returns the pair a concurrent refresh of it produced. `true`: this request
 * asks Keycloak; `null`: Redis is unavailable, ask Keycloak without the protection.
 */
async function claimOrJoin(key: string, store: ReuseStore, deps: ReuseDeps): Promise<true | null | RefreshPair> {
  const pollMs = deps.pollMs ?? 250;
  const rounds = deps.pollRounds ?? 12;
  for (let i = 0; ; i++) {
    let claimed: boolean;
    try {
      claimed = (await store.set(key, PENDING, 'PX', REFRESH_IN_FLIGHT_MS, 'NX')) === 'OK';
    } catch (err: any) {
      deps.warn(`Refresh reuse check skipped: ${err?.message ?? err}`);
      return null;
    }
    if (claimed) return true;
    let raw: string | null;
    try {
      raw = await store.get(key);
    } catch (err: any) {
      deps.warn(`Refresh reuse check skipped: ${err?.message ?? err}`);
      return null;
    }
    const cached = parsePair(raw);
    if (cached) return cached;
    // `null`: the other call failed and let go of the claim; try to claim it again.
    if (i >= rounds) throw new RefreshInFlightError();
    if (raw !== null && pollMs > 0) await new Promise((r) => setTimeout(r, pollMs));
  }
}

/**
 * Runs `call` (the Keycloak refresh) at most once per token: resolves to the new pair, or to the
 * pair a concurrent refresh of the same token produced; otherwise rethrows `call`'s error.
 */
export async function refreshWithReuseDetection(
  realm: string,
  refreshToken: string,
  call: () => Promise<RefreshPair>,
  deps: ReuseDeps,
): Promise<RefreshPair> {
  const key = rotationKey(realm, refreshToken);
  const store = deps.store;
  const claim = store ? await claimOrJoin(key, store, deps) : null;
  if (claim !== true && claim !== null) return claim;

  let pair: RefreshPair;
  try {
    pair = await call();
  } catch (err) {
    if (!store || claim === null) throw err;
    // Let go of the claim so a concurrent request is not left waiting for a pair that never comes.
    await store.del(key).catch(() => undefined);
    if (!isRefreshReuseError(err)) throw err;
    // Rotated before: a replay of a used token. End the session (the whole token family).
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

  if (store && claim === true) {
    // Live credentials: sealed at rest like every other secret parked in Redis (MFA challenges),
    // whenever DB_CRED_ENC_KEY is configured (security tick 2026-12-19, L2).
    const json = JSON.stringify(pair);
    const sealed = isEncryptionEnabled() ? (encryptField(json) as string) : json;
    await store.set(key, sealed, 'PX', REFRESH_REUSE_GRACE_MS).catch(() => undefined);
  }
  return pair;
}

import type { ApiToken } from './types';

export type ApiTokenState = 'active' | 'expired' | 'revoked';

/** What a token can do right now: a token past its expiry is refused, whatever its stored status says (#535). */
export function apiTokenState(t: Pick<ApiToken, 'status' | 'expiresAt'>, now = Date.now()): ApiTokenState {
  if (t.status !== 'active') return 'revoked';
  if (t.expiresAt && new Date(t.expiresAt).getTime() <= now) return 'expired';
  return 'active';
}

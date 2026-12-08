import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Unsubscribe tokens for product news mail.
 *
 * `v1.<userId base64url>.<HMAC-SHA256 base64url>`: no expiry, because a link in
 * an old mail must keep working; the version lets a future key rotation reject
 * every old link at once by moving to `v2`.
 */
export const UNSUBSCRIBE_TOKEN_VERSION = 'v1';

/**
 * The signing key: ANNOUNCEMENT_UNSUBSCRIBE_SECRET when set, otherwise a key
 * derived from DB_CRED_ENC_KEY (domain-separated, so the encryption key itself
 * is never used to sign). Null when neither is configured: no links can be made.
 */
export function unsubscribeSigningKey(explicitSecret?: string, dbCredEncKey?: string): string | null {
  const explicit = (explicitSecret ?? '').trim();
  if (explicit) return explicit;
  const base = (dbCredEncKey ?? '').trim();
  if (!base) return null;
  return createHmac('sha256', base).update('basefyio:announcement-unsubscribe').digest('hex');
}

function mac(key: string, userId: string, version: string): string {
  return createHmac('sha256', key).update(`unsubscribe:${version}:${userId}`).digest('base64url');
}

export function signUnsubscribeToken(userId: string, key: string): string {
  const id = Buffer.from(userId, 'utf8').toString('base64url');
  return `${UNSUBSCRIBE_TOKEN_VERSION}.${id}.${mac(key, userId, UNSUBSCRIBE_TOKEN_VERSION)}`;
}

/** The user id the token was issued for, or null for anything forged, altered or of another version. */
export function verifyUnsubscribeToken(token: string | undefined | null, key: string | null): string | null {
  if (!key || typeof token !== 'string' || token.length > 512) return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;
  const [version, id, given] = parts;
  if (version !== UNSUBSCRIBE_TOKEN_VERSION || !id || !given) return null;
  let userId: string;
  try {
    userId = Buffer.from(id, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  if (!userId || Buffer.from(userId, 'utf8').toString('base64url') !== id) return null;
  const expected = Buffer.from(mac(key, userId, version));
  const actual = Buffer.from(given);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  return userId;
}

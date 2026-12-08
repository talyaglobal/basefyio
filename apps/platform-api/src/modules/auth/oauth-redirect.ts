import { createHash, createHmac, timingSafeEqual } from 'crypto';

/**
 * Where the platform OAuth callback may send the browser, and the signed
 * `state` that carries that address through Keycloak.
 *
 * The callback puts the access and refresh tokens in the URL fragment, so the
 * redirect target is where the tokens go. It must therefore be on the
 * platform's own app (or admin) origin, whatever the state says: a value such
 * as `@evil.com` or `.evil.com` glued onto the base URL used to change the host.
 */

/** The origins the callback may hand tokens to: the app, plus the admin console when set. */
export function platformReturnOrigins(
  appUrl = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000',
  adminUrl = process.env.ADMIN_URL,
): string[] {
  const origins: string[] = [];
  for (const u of [appUrl, adminUrl]) {
    if (!u) continue;
    try {
      const o = new URL(u).origin;
      if (o !== 'null' && !origins.includes(o)) origins.push(o);
    } catch {
      /* a malformed setting adds nothing */
    }
  }
  return origins;
}

// Control characters (C0, DEL, C1) and the backslash: browsers drop or rewrite
// them, which is how `/\t/evil.com` or `/\evil.com` turn into another host.
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\\]/;

/** `s` and its percent-decoded forms (a few rounds), or null when one fails to decode. */
function decodedForms(s: string): string[] | null {
  const forms = [s];
  let cur = s;
  for (let k = 0; k < 3; k++) {
    let next: string;
    try {
      next = decodeURIComponent(cur);
    } catch {
      return null;
    }
    if (next === cur) break;
    forms.push(next);
    cur = next;
  }
  return forms;
}

/**
 * A single-slash path on our own origin: starts with exactly one `/`, carries
 * no `@`, backslash or control character, and no encoded form of them either.
 */
function isSafeRelativePath(p: string): boolean {
  const forms = decodedForms(p);
  if (!forms) return false;
  return forms.every(
    (f) => f.startsWith('/') && !f.startsWith('//') && !f.includes('@') && !UNSAFE_CHARS.test(f),
  );
}

/**
 * The checked return address for `raw`, or null when it is not one we hand
 * tokens to. Accepts a single-slash relative path, or an absolute http(s) URL
 * whose origin is exactly one of `allowedOrigins` and that carries no
 * credentials. The result is built with `new URL` and its origin checked
 * again, so string tricks cannot move the host.
 */
export function safeReturnUrl(raw: unknown, allowedOrigins: string[]): URL | null {
  if (typeof raw !== 'string' || !raw || raw.length > 2048 || !allowedOrigins.length) return null;
  if (UNSAFE_CHARS.test(raw)) return null;

  let target: URL;
  if (raw.startsWith('/')) {
    if (!isSafeRelativePath(raw)) return null;
    try {
      target = new URL(raw, allowedOrigins[0]);
    } catch {
      return null;
    }
  } else {
    // Absolute only: a scheme, then `//`. Rejects `https:evil.com`, `@host`,
    // `.host`, bare hosts and `javascript:` alike.
    if (!/^https?:\/\/[^/\\@]/i.test(raw)) return null;
    try {
      target = new URL(raw);
    } catch {
      return null;
    }
    const pathAndQuery = `${target.pathname}${target.search}`;
    if (!isSafeRelativePath(pathAndQuery)) return null;
  }

  if (target.protocol !== 'https:' && target.protocol !== 'http:') return null;
  if (target.username || target.password) return null;
  if (!allowedOrigins.includes(target.origin)) return null;
  target.hash = '';
  return target;
}

// ── Signed state ────────────────────────────────────────────────────────────

export interface PlatformOAuthState {
  redirectTo: string;
  mfaEnroll?: boolean;
}

/** A state is honoured for this long: the Keycloak login or authenticator setup, not a day. */
export const OAUTH_STATE_TTL_MS = 60 * 60_000;

/**
 * The HMAC key for the state. The same on every replica (each one must verify
 * a state another signed), from a dedicated secret when set, else from secrets
 * every installation already has. Derived, so the raw secret is never the key.
 */
function stateKey(): Buffer {
  const material =
    process.env.OAUTH_STATE_SECRET ||
    process.env.DB_CRED_ENC_KEY ||
    process.env.KEYCLOAK_ADMIN_PASSWORD ||
    'admin';
  return createHash('sha256').update(`basefyio-platform-oauth-state:${material}`).digest();
}

function sign(payload: string): string {
  return createHmac('sha256', stateKey()).update(payload).digest('base64url');
}

/** `payload.mac`: the return address (and enrolment flag) signed with a timestamp. */
export function encodeOAuthState(data: PlatformOAuthState, now = Date.now()): string {
  const payload = Buffer.from(
    JSON.stringify({ redirectTo: data.redirectTo, ...(data.mfaEnroll ? { mfaEnroll: true } : {}), iat: now }),
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

/**
 * The state's content when its signature holds and it is fresh, else null.
 * A null state is not a failed sign-in: the callback still completes, it just
 * trusts nothing the state says and returns to the default page.
 */
export function decodeOAuthState(state: unknown, now = Date.now()): PlatformOAuthState | null {
  if (typeof state !== 'string' || state.length > 8192) return null;
  const dot = state.indexOf('.');
  if (dot <= 0 || dot !== state.lastIndexOf('.')) return null;
  const payload = state.slice(0, dot);
  const given = Buffer.from(state.slice(dot + 1));
  const expected = Buffer.from(sign(payload));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const iat = Number(data?.iat);
    if (!Number.isFinite(iat) || now - iat > OAUTH_STATE_TTL_MS || iat - now > 60_000) return null;
    if (typeof data.redirectTo !== 'string') return null;
    return { redirectTo: data.redirectTo, mfaEnroll: data.mfaEnroll === true };
  } catch {
    return null;
  }
}

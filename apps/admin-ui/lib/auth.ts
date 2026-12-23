import Cookies from 'js-cookie';
import type { AuthTokens, UserInfo } from './types';

const TOKEN_KEY = 'basefyio_access_token';
const REFRESH_KEY = 'basefyio_refresh_token';
const ID_TOKEN_KEY = 'basefyio_id_token';
const AUTH_MARKER_KEY = 'basefyio_logged_in';
const ROOT_MARKER_KEY = 'basefyio_root';
const FORCE_PASSWORD_CHANGE_KEY = 'basefyio_force_password_change';
/** Readable marker the proxy sets next to the HttpOnly refresh-token cookie (lib/session-cookie.ts). */
const RT_MARKER_KEY = 'basefyio_rt_set';

/** Root domain for cross-subdomain cookies (e.g. `.basefyio.com`). */
function getRootDomain(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const hostname = window.location.hostname;
  if (hostname === 'localhost' || hostname === '127.0.0.1') return undefined;
  const parts = hostname.split('.');
  if (parts.length < 2) return undefined;
  return `.${parts.slice(-2).join('.')}`;
}

function getStorage() {
  if (typeof window === 'undefined') return null;
  return window.localStorage;
}

/**
 * The access token, from localStorage. It used to be mirrored in a
 * script-readable cookie as well (#15); a session that only has that old
 * copy is moved into localStorage once and the cookie is removed.
 */
export function getAccessToken(): string | undefined {
  const storage = getStorage();
  const stored = storage?.getItem(TOKEN_KEY);
  if (stored) return stored;
  const legacy = Cookies.get(TOKEN_KEY);
  if (legacy) {
    storage?.setItem(TOKEN_KEY, legacy);
    Cookies.remove(TOKEN_KEY, { path: '/' });
    return legacy;
  }
  return undefined;
}

/**
 * The refresh token lives in an HttpOnly cookie that the Next proxy sets and
 * reads (#15); page scripts never see it. The readable `basefyio_rt_set`
 * marker says the browser holds that cookie.
 */
function hasRefreshCookie(): boolean {
  return Cookies.get(RT_MARKER_KEY) === '1';
}

/**
 * A refresh token the browser still holds in JavaScript-readable storage:
 * an old session from before the cookie (localStorage or the old cookie
 * copy), or one that just arrived in an OAuth / console-handoff fragment. The
 * next refresh hands it to the proxy, which moves it into the HttpOnly cookie,
 * and then it is deleted here.
 */
function getPendingRefreshToken(): string | undefined {
  const storage = getStorage();
  return storage?.getItem(REFRESH_KEY) || Cookies.get(REFRESH_KEY) || undefined;
}

function dropPendingRefreshToken() {
  getStorage()?.removeItem(REFRESH_KEY);
  Cookies.remove(REFRESH_KEY, { path: '/' });
}

/** True while this origin holds a session (an access token, or a refresh token to get one). */
export function hasSession(): boolean {
  return !!getAccessToken() || !!getPendingRefreshToken() || hasRefreshCookie();
}

export function setTokens(tokens: AuthTokens) {
  const storage = getStorage();
  storage?.setItem(TOKEN_KEY, tokens.accessToken);
  if (tokens.refreshToken) {
    // Only from a URL fragment (OAuth, console handoff) or when the token was
    // too large for the cookie: keep it until the next refresh adopts it.
    storage?.setItem(REFRESH_KEY, tokens.refreshToken);
    Cookies.remove(REFRESH_KEY, { path: '/' });
  } else if (hasRefreshCookie()) {
    // The proxy has put the refresh token in the HttpOnly cookie.
    dropPendingRefreshToken();
  }
  if (tokens.idToken) {
    storage?.setItem(ID_TOKEN_KEY, tokens.idToken);
  } else {
    storage?.removeItem(ID_TOKEN_KEY);
  }
  const isSecure = typeof window !== 'undefined' && window.location.protocol === 'https:';
  // No script-readable cookie copy of the access token any more (#15): the
  // middleware never read it and the browser dropped it past ~4 KB anyway.
  Cookies.remove(TOKEN_KEY, { path: '/' });
  // Small marker cookie for middleware checks; avoids JWT cookie size limits.
  // Set on root domain so the marketing site can detect logged-in state.
  const rootDomain = getRootDomain();
  Cookies.set(AUTH_MARKER_KEY, '1', {
    expires: 30,
    sameSite: 'lax',
    path: '/',
    ...(rootDomain ? { domain: rootDomain } : {}),
    ...(isSecure ? { secure: true } : {}),
  });
  if (tokens.forcePasswordChange) {
    Cookies.set(FORCE_PASSWORD_CHANGE_KEY, '1', {
      expires: 7,
      sameSite: 'lax',
      path: '/',
      ...(isSecure ? { secure: true } : {}),
    });
  } else {
    Cookies.remove(FORCE_PASSWORD_CHANGE_KEY, { path: '/' });
  }
}

export type RefreshResult =
  | { ok: true; tokens: AuthTokens }
  /** The refresh token was genuinely rejected (400/401): the session is over. */
  | { ok: false; rejected: true; status: number }
  /** Network failure or 5xx: try again later, log nobody out. */
  | { ok: false; rejected: false; status: number };

let refreshInFlight: Promise<RefreshResult> | null = null;
/** Counts sign-outs, so a refresh that was under way cannot bring an ended session back. */
let sessionsEnded = 0;

/**
 * Trade the refresh token for a new access token through the same-origin
 * proxy, which reads the HttpOnly cookie. One refresh at a time per tab.
 * Does not clear anything itself: the caller decides, and only a rejected
 * result may end the session.
 */
export function refreshSession(): Promise<RefreshResult> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async (): Promise<RefreshResult> => {
    const pending = getPendingRefreshToken();
    const endedBefore = sessionsEnded;
    let res: Response;
    try {
      res = await fetch('/api/proxy/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify(pending ? { refreshToken: pending } : {}),
      });
    } catch {
      return { ok: false, rejected: false, status: 0 };
    }
    if (res.ok) {
      let tokens: AuthTokens | null = null;
      try {
        tokens = (await res.json()) as AuthTokens;
      } catch {
        tokens = null;
      }
      if (!tokens?.accessToken) return { ok: false, rejected: false, status: res.status };
      if (sessionsEnded !== endedBefore) return { ok: false, rejected: false, status: 0 };
      setTokens(tokens);
      return { ok: true, tokens };
    }
    if (res.status === 400 || res.status === 401) return { ok: false, rejected: true, status: res.status };
    return { ok: false, rejected: false, status: res.status };
  })().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

/**
 * Cross-subdomain marker for ROOT accounts, so basefyio.com can show the Admin
 * link in its footer without being able to read the session itself. It is only
 * a UI hint — every admin route is still gated by the API.
 */
export function setRootMarker(isRoot: boolean) {
  if (typeof window === 'undefined') return;
  const rootDomain = getRootDomain();
  const isSecure = window.location.protocol === 'https:';
  if (isRoot) {
    Cookies.set(ROOT_MARKER_KEY, '1', {
      expires: 30,
      sameSite: 'lax',
      path: '/',
      ...(rootDomain ? { domain: rootDomain } : {}),
      ...(isSecure ? { secure: true } : {}),
    });
  } else {
    Cookies.remove(ROOT_MARKER_KEY, { path: '/', ...(rootDomain ? { domain: rootDomain } : {}) });
  }
}

export function clearTokens() {
  sessionsEnded++;
  const storage = getStorage();
  storage?.removeItem(TOKEN_KEY);
  storage?.removeItem(REFRESH_KEY);
  storage?.removeItem(ID_TOKEN_KEY);
  Cookies.remove(TOKEN_KEY, { path: '/' });
  Cookies.remove(REFRESH_KEY, { path: '/' });
  // The HttpOnly cookie itself is cleared by the proxy (logout, rejected refresh).
  Cookies.remove(RT_MARKER_KEY, { path: '/' });
  const rootDomain = getRootDomain();
  Cookies.remove(AUTH_MARKER_KEY, { path: '/', ...(rootDomain ? { domain: rootDomain } : {}) });
  Cookies.remove(ROOT_MARKER_KEY, { path: '/', ...(rootDomain ? { domain: rootDomain } : {}) });
  Cookies.remove(FORCE_PASSWORD_CHANGE_KEY, { path: '/' });
}

/**
 * True when some basefyio origin holds a session: the marker lives on the root
 * domain, so the admin console can see that app.<domain> is signed in even
 * though the tokens themselves stay in that origin's localStorage.
 */
export function hasSessionMarker(): boolean {
  return Cookies.get(AUTH_MARKER_KEY) === '1';
}

/**
 * A refresh token still readable by script (see getPendingRefreshToken), or
 * undefined once it lives only in the HttpOnly cookie. Callers that need the
 * token server-side send nothing and let the proxy add it from the cookie.
 */
export function getRefreshToken(): string | undefined {
  return getPendingRefreshToken();
}

export function getIdToken(): string | undefined {
  const storage = getStorage();
  return storage?.getItem(ID_TOKEN_KEY) || undefined;
}

/** Decode JWT payload segment (handles base64url used by Keycloak). */
function decodeJwtPayloadSegment(segment: string): Record<string, unknown> | null {
  try {
    const base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    const json = atob(padded);
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function pickLoginLabel(payload: Record<string, unknown>): string {
  const email = payload.email;
  const preferred = payload.preferred_username;
  if (typeof email === 'string' && email.trim()) return email.trim();
  if (typeof preferred === 'string' && preferred.trim()) return preferred.trim();
  const sub = payload.sub;
  if (typeof sub === 'string' && sub.trim()) return sub.trim();
  return '';
}

export function parseJwt(token: string): UserInfo | null {
  try {
    const segment = token.split('.')[1];
    if (!segment) return null;
    const payload = decodeJwtPayloadSegment(segment);
    if (!payload) return null;
    const sub = typeof payload.sub === 'string' ? payload.sub : '';
    if (!sub) return null;
    const email = pickLoginLabel(payload);
    const preferred_username =
      typeof payload.preferred_username === 'string'
        ? payload.preferred_username
        : email || sub;
    const roles = (payload.realm_access as { roles?: string[] } | undefined)?.roles ?? [];
    return {
      sub,
      email,
      preferred_username,
      roles,
    };
  } catch {
    return null;
  }
}

export function isAuthenticated(): boolean {
  const hasToken = !!getAccessToken();
  // Ensure the cross-domain marker cookie exists when the user is logged in.
  // Existing sessions may have the old cookie scoped only to app.basefyio.com;
  // re-setting it on the root domain lets basefyio.com detect the session.
  if (hasToken && typeof document !== 'undefined') {
    const rootDomain = getRootDomain();
    // Only re-set if we can detect a root domain (production) and the cookie
    // might not yet be on the root domain.
    if (rootDomain) {
      Cookies.set(AUTH_MARKER_KEY, '1', {
        expires: 30,
        sameSite: 'lax',
        path: '/',
        domain: rootDomain,
        ...(window.location.protocol === 'https:' ? { secure: true } : {}),
      });
    }
  }
  return hasToken;
}

export function getTokenExpiry(): number | null {
  const token = getAccessToken();
  if (!token) return null;
  try {
    const segment = token.split('.')[1];
    if (!segment) return null;
    const payload = decodeJwtPayloadSegment(segment);
    const exp = payload?.exp;
    return typeof exp === 'number' ? exp * 1000 : null;
  } catch {
    return null;
  }
}

/** An access token is renewed this long before it ends. */
const REFRESH_AHEAD_MS = 180_000;

let refreshTimer: ReturnType<typeof setTimeout> | null = null;

export function startProactiveRefresh() {
  stopProactiveRefresh();

  function schedule() {
    const expiry = getTokenExpiry();
    if (!expiry) return;

    // Refresh well before expiry to avoid 401 bursts and surprise logouts on slow networks
    const delay = Math.max(expiry - Date.now() - REFRESH_AHEAD_MS, 5_000);

    refreshTimer = setTimeout(async () => {
      await doRefresh();
    }, delay);
  }

  async function doRefresh() {
    if (!hasSession()) return;
    const result = await refreshSession();
    if (result.ok) {
      schedule();
      return;
    }
    // Auth or transient failures: keep retrying. A background refresh NEVER
    // logs the user out; a rejected session is handled where a request needs it.
    const backoff = result.rejected ? 60_000 : 30_000;
    refreshTimer = setTimeout(() => void doRefresh(), backoff);
  }

  // Also refresh when the tab becomes visible again (laptop open, tab switch)
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  // A refresh token still in script-readable storage (a session from before
  // the HttpOnly cookie, or one just delivered in a URL fragment) is moved
  // into the cookie right away instead of waiting for the access token to age.
  if (getPendingRefreshToken()) {
    void doRefresh();
    return;
  }
  schedule();
}

function onVisibilityChange() {
  if (document.visibilityState !== 'visible') return;
  const expiry = getTokenExpiry();
  if (!expiry) return;
  // The timer may have slept with the tab. A token that is not due yet is left alone: every switch
  // to the tab used to ask for a new one.
  if (expiry - Date.now() < REFRESH_AHEAD_MS && hasSession()) {
    void refreshSession();
  }
}

export function stopProactiveRefresh() {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange);
  }
}

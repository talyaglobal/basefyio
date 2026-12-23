/**
 * The browser half of the mobile app's sign-in (app/mobile-authorize, app/mobile-callback).
 * API side: apps/platform-api/src/modules/mobile/mobile-auth.controller.ts.
 */

const STATE_RE = /^[a-f0-9]{32}$/;
const CODE_RE = /^[a-f0-9]{64}$/;
const PENDING_KEY = 'basefyio_mobile_login';
/** As long as the API keeps the request; an older one would only show "expired". */
const PENDING_TTL_MS = 15 * 60 * 1000;

export function isMobileLoginState(state: string | null | undefined): state is string {
  return !!state && STATE_RE.test(state);
}

export function mobileAuthorizePath(state: string, retried = false): string {
  return `/mobile-authorize?state=${encodeURIComponent(state)}${retried ? '&retried=1' : ''}`;
}

type TabStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function tabStorage(): TabStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Remembers the request in this tab while the user signs in. A `?next=` alone would be lost on the way through a
 * social provider, an authenticator set-up or a sign-up with a mail code.
 */
export function rememberMobileLogin(path: string, storage = tabStorage(), now = Date.now()): void {
  try {
    storage?.setItem(PENDING_KEY, JSON.stringify({ path, at: now }));
  } catch {
    /* storage blocked: `?next=` still covers the password sign-in */
  }
}

/** Once the user is back on the request, signed in. */
export function forgetMobileLogin(storage = tabStorage()): void {
  try {
    storage?.removeItem(PENDING_KEY);
  } catch {
    /* storage blocked: nothing was remembered */
  }
}

/**
 * Where a finished sign-in in this tab goes back to; null when no app is waiting. Reading keeps it: the sign-in
 * pages may ask twice (an effect that runs again) and must get the same answer.
 */
export function pendingMobileLogin(storage = tabStorage(), now = Date.now()): string | null {
  try {
    const raw = storage?.getItem(PENDING_KEY);
    if (!raw) return null;
    const { path, at } = JSON.parse(raw) as { path?: unknown; at?: unknown };
    if (typeof at !== 'number' || now - at > PENDING_TTL_MS || typeof path !== 'string') return null;
    // Rebuilt from its checked parts, so nothing else in storage can become a destination.
    const [pathname, query = ''] = path.split('?');
    const params = new URLSearchParams(query);
    const state = params.get('state');
    return pathname === '/mobile-authorize' && isMobileLoginState(state)
      ? mobileAuthorizePath(state, params.get('retried') === '1')
      : null;
  } catch {
    return null;
  }
}

/** The page the API sends the browser to at the end: /mobile-callback on this dashboard, nothing else. */
export function isMobileCallbackUrl(raw: string, origin: string): boolean {
  try {
    const u = new URL(raw);
    return u.origin === origin && u.pathname === '/mobile-callback';
  } catch {
    return false;
  }
}

export type MobileCallback =
  | { kind: 'code'; appUrl: string }
  | { kind: 'denied'; appUrl: string }
  | { kind: 'failed'; appUrl: string };

/**
 * What /mobile-callback offers when the app did not take the link itself. The app's own scheme gets the same
 * parameters; the code is useless to any other app that claims the scheme, because the nonce stays on the device.
 */
export function mobileCallback(params: URLSearchParams): MobileCallback {
  const code = params.get('code');
  if (code && CODE_RE.test(code)) return { kind: 'code', appUrl: `basefyio://auth/callback?code=${code}` };
  if (params.get('error') === 'access_denied') return { kind: 'denied', appUrl: 'basefyio://auth/callback?error=access_denied' };
  return { kind: 'failed', appUrl: 'basefyio://auth/callback?error=failed' };
}

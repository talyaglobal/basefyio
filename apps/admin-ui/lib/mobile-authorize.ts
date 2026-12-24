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

/**
 * Takes the query out of the address bar and of this history entry. The entry's state goes too: Next.js keeps the
 * whole address in it, and its own replaceState (an own property of `history`) would copy that over, hence the
 * browser's.
 */
export function dropQuery({ location, history }: Pick<Window, 'location' | 'history'>): void {
  if (location.search) Object.getPrototypeOf(history).replaceState.call(history, null, '', location.pathname);
}

const CALLBACK_ERRORS = [
  'access_denied',
  'account_locked',
  'too_many_attempts',
  'wrong_account',
  'no_sign_in_method',
  'session_not_created',
] as const;
export type MobileCallbackError = (typeof CALLBACK_ERRORS)[number];

export type MobileCallback = { kind: 'code'; appUrl: string } | { kind: MobileCallbackError; appUrl: string };

/**
 * What /mobile-callback has when the app did not take the link itself, and the same result for the app's own scheme.
 * The scheme is for simulators and local work only (MOBILE_CUSTOM_SCHEME_FALLBACK): any app can claim it, and one that
 * also started the sign-in, with a nonce of its own, could exchange the code.
 */
export function mobileCallback(params: URLSearchParams): MobileCallback {
  const code = params.get('code');
  if (code && CODE_RE.test(code)) return { kind: 'code', appUrl: `basefyio://auth/callback?code=${code}` };
  const error = params.get('error');
  const kind = CALLBACK_ERRORS.find((e) => e === error) ?? 'session_not_created';
  return { kind, appUrl: `basefyio://auth/callback?error=${kind}` };
}

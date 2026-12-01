import type { NextRequest, NextResponse } from 'next/server';

/**
 * Server side of the refresh-token cookie (#15). Used only by the Next route
 * handlers under /api/proxy; the browser never reads the token.
 *
 * - `basefyio_rt` holds the refresh token: HttpOnly, Secure, SameSite=Strict,
 *   host-only (app. and admin. each keep their own), and scoped to
 *   /api/proxy/auth so it rides only on refresh, logout, CLI authorize and
 *   the console handoff.
 * - `basefyio_rt_set=1` is a readable marker on `/` with the same lifetime:
 *   it tells the client the browser accepted the cookie, so an old
 *   localStorage copy of the refresh token may be deleted.
 */
export const RT_COOKIE = 'basefyio_rt';
export const RT_MARKER_COOKIE = 'basefyio_rt_set';
export const RT_COOKIE_PATH = '/api/proxy/auth';
const MAX_AGE_S = 30 * 24 * 60 * 60;
/** Browsers drop cookies past ~4 KB; above this the token stays out of the cookie. */
const MAX_COOKIE_VALUE = 3800;

export function requestHost(request: NextRequest): string {
  return (request.headers.get('x-forwarded-host') || request.headers.get('host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
}

/** Secure everywhere except plain-http localhost (local development). */
function isSecure(request: NextRequest): boolean {
  const proto = (request.headers.get('x-forwarded-proto') || new URL(request.url).protocol.replace(':', ''))
    .split(',')[0]
    .trim();
  if (proto === 'https') return true;
  return !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(requestHost(request));
}

export function readRefreshCookie(request: NextRequest): string | undefined {
  const v = request.cookies.get(RT_COOKIE)?.value;
  return v ? v : undefined;
}

/**
 * Store the refresh token in the HttpOnly cookie. Returns false (and sets
 * nothing) when the token is too large for a cookie; the caller then leaves
 * it in the response body, as before.
 */
export function setRefreshCookie(request: NextRequest, response: NextResponse, refreshToken: string): boolean {
  if (!refreshToken || refreshToken.length > MAX_COOKIE_VALUE) return false;
  const secure = isSecure(request);
  response.cookies.set(RT_COOKIE, refreshToken, {
    httpOnly: true,
    secure,
    sameSite: 'strict',
    path: RT_COOKIE_PATH,
    maxAge: MAX_AGE_S,
  });
  response.cookies.set(RT_MARKER_COOKIE, '1', {
    httpOnly: false,
    secure,
    sameSite: 'strict',
    path: '/',
    maxAge: MAX_AGE_S,
  });
  return true;
}

export function clearRefreshCookie(request: NextRequest, response: NextResponse) {
  const secure = isSecure(request);
  response.cookies.set(RT_COOKIE, '', { httpOnly: true, secure, sameSite: 'strict', path: RT_COOKIE_PATH, maxAge: 0 });
  response.cookies.set(RT_MARKER_COOKIE, '', { httpOnly: false, secure, sameSite: 'strict', path: '/', maxAge: 0 });
}

/** The incoming Cookie header without the refresh-token cookie, so it is never forwarded upstream. */
export function cookieHeaderWithoutRefresh(header: string | null): string | null {
  if (!header) return header;
  const kept = header
    .split(';')
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith(`${RT_COOKIE}=`));
  return kept.length ? kept.join('; ') : null;
}

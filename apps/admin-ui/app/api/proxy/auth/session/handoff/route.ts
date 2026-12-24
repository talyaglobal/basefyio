/**
 * Console session handoff, server side (#15). Runs on app.<domain>, which
 * keeps its refresh token in an HttpOnly cookie that page scripts cannot
 * read. It refreshes that session here and redirects to admin.<domain>/login
 * with the tokens in the URL fragment (never sent to a server), the same
 * delivery the OAuth callback uses. Script on app.<domain> never sees the
 * refresh token: the redirect goes straight to the admin host.
 */

import { NextRequest, NextResponse } from 'next/server';
import { clearRefreshCookie, readRefreshCookie, requestHost, setRefreshCookie } from '@/lib/session-cookie';

const BACKEND_URL = process.env.API_INTERNAL_URL || 'http://localhost:4000';

export const dynamic = 'force-dynamic';

function noStore(res: NextResponse) {
  res.headers.set('cache-control', 'no-store');
  res.headers.set('referrer-policy', 'no-referrer');
  return res;
}

export async function GET(request: NextRequest) {
  const host = requestHost(request);
  if (!host.startsWith('app.')) {
    return noStore(NextResponse.redirect(new URL('/dashboard', request.url)));
  }
  const consoleOrigin = `https://admin.${host.slice('app.'.length)}`;
  const requested = request.nextUrl.searchParams.get('next') || '';
  const next = requested === '/console' || requested.startsWith('/console/') ? requested : '/console';
  const loginUrl = `${consoleOrigin}/login?next=${encodeURIComponent(next)}`;
  const nothing = () => noStore(NextResponse.redirect(`${loginUrl}&handoff=none`));

  const refreshToken = readRefreshCookie(request);
  if (!refreshToken) return nothing();

  let upstream: Response;
  try {
    upstream = await fetch(`${BACKEND_URL}/api/auth/refresh`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(request.headers.get('x-forwarded-for') ? { 'x-forwarded-for': request.headers.get('x-forwarded-for')! } : {}),
        // Behind Cloudflare the forwarded address is the edge's; the API reads the visitor from this one.
        ...(request.headers.get('cf-connecting-ip') ? { 'cf-connecting-ip': request.headers.get('cf-connecting-ip')! } : {}),
      },
      body: JSON.stringify({ refreshToken }),
    });
  } catch {
    // Backend unreachable: let the console show its sign-in form; the app's
    // own session is untouched.
    return nothing();
  }

  if (!upstream.ok) {
    const res = nothing();
    // Only a genuinely rejected token ends the app's session as well.
    if (upstream.status === 400 || upstream.status === 401) clearRefreshCookie(request, res);
    return res;
  }

  const tokens = (await upstream.json().catch(() => null)) as {
    accessToken?: string;
    refreshToken?: string;
    idToken?: string;
    expiresIn?: number;
  } | null;
  if (!tokens?.accessToken || !tokens.refreshToken) return nothing();

  const fragment = new URLSearchParams({
    access_token: tokens.accessToken,
    refresh_token: tokens.refreshToken,
    expires_in: String(tokens.expiresIn ?? 300),
    token_type: 'Bearer',
  });
  if (tokens.idToken) fragment.set('id_token', tokens.idToken);
  const res = noStore(NextResponse.redirect(`${loginUrl}#${fragment.toString()}`));
  // The app keeps its session too: store the (possibly rotated) token.
  setRefreshCookie(request, res, tokens.refreshToken);
  return res;
}

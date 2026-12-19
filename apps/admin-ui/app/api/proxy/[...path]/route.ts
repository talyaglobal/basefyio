import { NextRequest, NextResponse } from 'next/server';
import {
  clearRefreshCookie,
  cookieHeaderWithoutRefresh,
  readRefreshCookie,
  setRefreshCookie,
} from '@/lib/session-cookie';

const BACKEND_URL =
  process.env.API_INTERNAL_URL || 'http://localhost:4000';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Validate Origin/Referer for state-changing requests to prevent CSRF. */
function validateOrigin(request: NextRequest): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return true;
  const origin = request.headers.get('origin');
  const referer = request.headers.get('referer');
  const host = request.headers.get('host');
  if (!host) return false;
  // Accept same-origin requests
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      return originHost === host;
    } catch { return false; }
  }
  if (referer) {
    try {
      const refHost = new URL(referer).host;
      return refHost === host;
    } catch { return false; }
  }
  // No origin or referer — could be server-side fetch, allow cautiously
  return true;
}

/** Auth calls that take the refresh token in the body; the cookie supplies it when the body has none. */
const NEEDS_REFRESH_TOKEN = new Set(['auth/refresh', 'auth/logout', 'auth/cli-authorize']);

/**
 * Responses whose `refreshToken` moves into the HttpOnly cookie (#15): every
 * platform auth answer (login, refresh, signup, password reset, ...) except
 * the CLI exchange, whose caller is the CLI and not this browser.
 */
function movesRefreshToken(apiPath: string): boolean {
  return apiPath.startsWith('auth/') && !apiPath.startsWith('auth/cli/') && apiPath !== 'auth/logout';
}

async function proxy(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const { path } = await params;

  // Block path traversal attempts
  if (path.some((seg) => seg === '..' || seg === '.' || seg.includes('\0'))) {
    return NextResponse.json({ message: 'Invalid path' }, { status: 400 });
  }

  // CSRF protection: reject cross-origin state-changing requests
  if (!validateOrigin(request)) {
    return NextResponse.json({ message: 'Forbidden' }, { status: 403 });
  }

  const url = new URL(request.url);
  const query = url.search;
  const target = `${BACKEND_URL}/api/${path.join('/')}${query}`;

  const apiPath = path.join('/').toLowerCase();
  const headers = new Headers(request.headers);
  // The refresh-token cookie is ours; it never goes upstream.
  const cookieHeader = cookieHeaderWithoutRefresh(request.headers.get('cookie'));
  if (cookieHeader) headers.set('cookie', cookieHeader);
  else headers.delete('cookie');
  headers.delete('host');
  headers.delete('connection');
  headers.delete('content-length');
  headers.delete('transfer-encoding');

  const hasBody = !['GET', 'HEAD'].includes(request.method);
  const contentType = request.headers.get('content-type') || '';
  const isMultipart = contentType.includes('multipart/form-data');
  // Raw binary bodies (resumable upload chunks, gzip function archives) must not be read as text:
  // decoding to UTF-8 corrupts the bytes (#530: function deploys failed with ARCHIVE_NOT_GZIP).
  const isBinaryBody =
    isMultipart ||
    /application\/(offset\+octet-stream|octet-stream|gzip|x-gzip|x-tar|zip)/i.test(contentType);

  try {
    let body: BodyInit | null = null;
    if (hasBody) {
      if (isBinaryBody) {
        body = await request.arrayBuffer();
      } else {
        body = await request.text();
      }
    }

    // Refresh, logout and CLI authorize: the browser no longer holds the
    // refresh token, so take it from the HttpOnly cookie when the body has
    // none. A token in the body (an old localStorage copy, or one that just
    // arrived in an OAuth or console-handoff fragment) wins: it is the newer.
    let tokenFromCookie = false;
    if (request.method === 'POST' && NEEDS_REFRESH_TOKEN.has(apiPath)) {
      let parsed: Record<string, unknown> = {};
      try {
        const v = typeof body === 'string' && body.trim() ? JSON.parse(body) : {};
        if (v && typeof v === 'object' && !Array.isArray(v)) parsed = v as Record<string, unknown>;
      } catch {
        parsed = {};
      }
      if (typeof parsed.refreshToken !== 'string' || !parsed.refreshToken) {
        const fromCookie = readRefreshCookie(request);
        if (fromCookie) {
          parsed.refreshToken = fromCookie;
          tokenFromCookie = true;
        } else if (apiPath === 'auth/refresh') {
          // Nothing to refresh with: the session is genuinely gone.
          const res = NextResponse.json({ message: 'No session' }, { status: 401 });
          clearRefreshCookie(request, res);
          return res;
        }
      }
      body = JSON.stringify(parsed);
      headers.set('content-type', 'application/json');
    }

    const upstream = await fetch(target, {
      method: request.method,
      headers,
      body,
    });

    const upstreamCt = upstream.headers.get('content-type') || '';

    // Pass binary responses through untouched — reading them as text mangles
    // bytes > 127 and corrupts the file (e.g. a PDF then renders as a blank page).
    if (
      upstreamCt.includes('application/octet-stream') ||
      upstreamCt.includes('application/zip') ||
      upstreamCt.includes('application/pdf') ||
      upstreamCt.includes('image/') ||
      upstreamCt.includes('application/vnd.') ||
      upstreamCt.includes('octet') ||
      /application\/(x-)?(gzip|tar|x-tar|x-compressed-tar)/i.test(upstreamCt)
    ) {
      // Streamed, never buffered: a project export or backup can be hundreds of MB,
      // and holding it in memory here could take the dashboard pod down (#417).
      // The length is passed on only when fetch did not decode the body, so the
      // browser can tell a cut-off download from a complete one.
      const length = upstream.headers.get('content-encoding') ? null : upstream.headers.get('content-length');
      return new NextResponse(upstream.body, {
        status: upstream.status,
        headers: {
          'content-type': upstreamCt,
          ...(length ? { 'content-length': length } : {}),
          ...(upstream.headers.get('content-disposition')
            ? { 'content-disposition': upstream.headers.get('content-disposition')! }
            : {}),
        },
      });
    }

    if (upstreamCt.includes('text/event-stream')) {
      return new NextResponse(upstream.body, {
        status: upstream.status,
        headers: {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        },
      });
    }

    let responseBody = await upstream.text();

    // Move a freshly issued refresh token out of the JSON and into the cookie.
    let newRefreshToken: string | null = null;
    if (upstream.ok && movesRefreshToken(apiPath) && upstreamCt.includes('application/json')) {
      try {
        const json = JSON.parse(responseBody) as Record<string, unknown>;
        if (json && typeof json === 'object' && typeof json.refreshToken === 'string' && json.refreshToken) {
          newRefreshToken = json.refreshToken;
          delete json.refreshToken;
          responseBody = JSON.stringify(json);
        }
      } catch {
        // Not JSON after all: pass it through untouched.
      }
    }

    // These statuses may not carry a body: even an empty string makes the Response
    // constructor throw, which turned a successful delete into "Backend unreachable".
    const noBody = [204, 205, 304].includes(upstream.status);
    const response = new NextResponse(noBody ? null : responseBody, {
      status: upstream.status,
      headers: {
        'content-type': upstreamCt || 'application/json',
        ...(apiPath.startsWith('auth/') ? { 'cache-control': 'no-store' } : {}),
        ...(upstream.headers.get('content-disposition') ? { 'content-disposition': upstream.headers.get('content-disposition')! } : {}),
        ...(upstream.headers.get('x-export-errors') ? { 'x-export-errors': upstream.headers.get('x-export-errors')! } : {}),
      },
    });

    if (newRefreshToken && !setRefreshCookie(request, response, newRefreshToken)) {
      // Too large for a cookie: hand it back in the body, as before.
      return new NextResponse(JSON.stringify({ ...JSON.parse(responseBody), refreshToken: newRefreshToken }), {
        status: upstream.status,
        headers: { 'content-type': upstreamCt || 'application/json', 'cache-control': 'no-store' },
      });
    }
    if (apiPath === 'auth/logout' && request.method === 'POST') {
      clearRefreshCookie(request, response);
    } else if (
      apiPath === 'auth/refresh' &&
      tokenFromCookie &&
      (upstream.status === 400 || upstream.status === 401)
    ) {
      // The cookie's token was genuinely rejected; transient 5xx keep it.
      clearRefreshCookie(request, response);
    }
    return response;
  } catch {
    return NextResponse.json(
      { message: 'Backend unreachable' },
      { status: 502 },
    );
  }
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;

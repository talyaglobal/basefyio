import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { NONCE_HEADER, buildCsp, createNonce, cspHeader, type CspEnv } from '@/lib/csp';
import { SURFACE_HEADER, isConsolePath, uiSurface } from '@/lib/i18n/surface';

const PUBLIC_PATHS = ['/login', '/signup', '/'];
const FORCE_PASSWORD_CHANGE_PATH = '/set-new-password';

/** The old in-app admin routes, mapped onto their place in the root console. */
function legacyAdminToConsole(pathname: string): string | null {
  if (pathname === '/dashboard/admin') return '/console/manage';
  if (pathname.startsWith('/dashboard/admin/')) return `/console/${pathname.slice('/dashboard/admin/'.length)}`;
  return null;
}

/**
 * The root console lives on its own host. `admin.<domain>` serves /console
 * and sends everything in /dashboard to `app.<domain>`; `app.<domain>` hands
 * console and old admin routes over to `admin.<domain>`. Sessions are per
 * origin; the console borrows the app's through /auth/handoff. Other hosts
 * (localhost, previews) are left alone.
 */
function splitConsoleHost(request: NextRequest): NextResponse | null {
  const host = (request.headers.get('x-forwarded-host') || request.headers.get('host') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const { pathname, search } = request.nextUrl;
  const legacy = legacyAdminToConsole(pathname);

  if (host.startsWith('admin.')) {
    if (pathname === '/') return NextResponse.redirect(new URL('/console', `https://${host}`));
    if (legacy) return NextResponse.redirect(new URL(legacy + search, `https://${host}`));
    // Includes bare /dashboard, so a non-root bounced off a console page lands
    // on the app instead of looping back into the console.
    if (pathname.startsWith('/dashboard')) {
      return NextResponse.redirect(new URL(pathname + search, `https://app.${host.slice('admin.'.length)}`));
    }
  } else if (host.startsWith('app.') && (legacy || isConsolePath(pathname))) {
    return NextResponse.redirect(new URL((legacy ?? pathname) + search, `https://admin.${host.slice('app.'.length)}`));
  }
  return null;
}

/** `next()` for a page: hands the renderer the nonce and the surface through the request headers. */
type Continue = () => NextResponse;

/**
 * Every page gets a Content-Security-Policy with a fresh nonce (#623). Next.js reads the nonce from
 * the request's own Content-Security-Policy header and puts it on the scripts it renders, in
 * report-only mode too. `CSP_MODE=report-only` in the container's environment stops enforcing
 * without a rebuild.
 */
export function middleware(request: NextRequest) {
  // Named one by one: the bundler replaces `process.env.X`, not `process.env`.
  const env: CspEnv = {
    CSP_MODE: process.env.CSP_MODE,
    CSP_CONNECT_SRC: process.env.CSP_CONNECT_SRC,
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_DOCS_URL: process.env.NEXT_PUBLIC_DOCS_URL,
    NODE_ENV: process.env.NODE_ENV,
  };
  const first = (name: string) => (request.headers.get(name) || '').split(',')[0].trim();
  const host = first('x-forwarded-host') || first('host');
  const nonce = createNonce();
  const policy = buildCsp(
    {
      nonce,
      host,
      protocol: first('x-forwarded-proto') || request.nextUrl.protocol.replace(':', ''),
    },
    env,
  );
  const response = route(request, () => {
    const headers = new Headers(request.headers);
    headers.set(NONCE_HEADER, nonce);
    headers.set(SURFACE_HEADER, uiSurface(host, request.nextUrl.pathname));
    headers.set('Content-Security-Policy', policy);
    return NextResponse.next({ request: { headers } });
  });
  response.headers.set(...cspHeader(policy, env));
  return response;
}

function route(request: NextRequest, next: Continue): NextResponse {
  const { pathname } = request.nextUrl;

  const consoleRedirect = splitConsoleHost(request);
  if (consoleRedirect) return consoleRedirect;

  if (PUBLIC_PATHS.some((p) => pathname === p)) {
    return next();
  }

  // IMPORTANT: do NOT redirect to /login from middleware based on cookies.
  // The source of truth for the session is the access token in localStorage,
  // which middleware (server-side) cannot read. The JWT cookie is also dropped
  // by the browser when the token exceeds the ~4KB cookie limit. Both caused a
  // brand-new tab / fresh navigation to bounce to /login even though the user
  // was still logged in. Auth is enforced client-side in dashboard/layout.tsx
  // (which reads localStorage and persists across tabs/restarts) and by the API
  // (every request needs the bearer token), so the page route itself stays
  // open and the client redirects genuinely logged-out users. This is what
  // makes "never log out unless the user explicitly logs out" hold.
  const forcePasswordChange = request.cookies.get('basefyio_force_password_change')?.value === '1';

  // Enforce forced-password-change before any dashboard page.
  // This keeps users out of dashboard routes until they set a new password.
  if (forcePasswordChange && pathname.startsWith('/dashboard')) {
    const setPasswordUrl = new URL(FORCE_PASSWORD_CHANGE_PATH, request.url);
    return NextResponse.redirect(setPasswordUrl);
  }

  // If user no longer needs forced change, keep this route inaccessible.
  if (!forcePasswordChange && pathname === FORCE_PASSWORD_CHANGE_PATH) {
    const dashboardUrl = new URL('/dashboard', request.url);
    return NextResponse.redirect(dashboardUrl);
  }

  // Note: FROZEN account restriction is handled in dashboard/layout.tsx (client-side)
  // This provides better UX with real-time subscription data and toast notifications.
  // Frozen accounts are automatically redirected to /dashboard/billing when detected.

  return next();
}

export const config = {
  // Every page, so that each one carries the policy; not the API and not the build's static files,
  // which keep the short policy of next.config.js.
  matcher: ['/((?!api/|_next/).*)'],
};

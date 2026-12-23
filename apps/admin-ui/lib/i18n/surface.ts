/**
 * The three interfaces this app serves; each has its own list of enabled languages (packages/i18n):
 * the sign-in pages, the operator console, and the dashboard, which is everything else.
 */
export type UiSurface = 'auth' | 'app' | 'console';

/**
 * The pages of `auth`: exactly those whose whole text is in the catalogs, so that they can be switched
 * to a language before the dashboard is translated. They are the pages of the `app-auth` bucket of
 * scripts/i18n-lint.config.mjs; lib/__tests__/i18n-surface.test.ts holds the two equal. Whole paths, not
 * prefixes: "/login/x" is the not-found page, whose text is not in the catalogs.
 */
export const AUTH_PATHS: readonly string[] = [
  '/auth/handoff',
  '/cli-authorize',
  '/forgot-password',
  '/login',
  '/mobile-authorize',
  '/mobile-callback',
  '/reset-password',
  '/set-new-password',
  '/signup',
  '/unsubscribe',
];

/** Set by middleware.ts on every page request (a value sent by the browser is overwritten). */
export const SURFACE_HEADER = 'x-bf-surface';

export const isConsolePath = (pathname: string) => pathname === '/console' || pathname.startsWith('/console/');

const isLegacyAdminPath = (pathname: string) =>
  pathname === '/dashboard/admin' || pathname.startsWith('/dashboard/admin/');

/** The surface the middleware named; the dashboard when it named none. */
export const parseSurface = (value: string | null): UiSurface => (value === 'auth' || value === 'console' ? value : 'app');

/**
 * A sign-in page is one on every host: `admin.<domain>` serves the same pages. On every other path
 * `admin.<domain>` is the operator console, and `app.<domain>` never is (middleware.ts redirects console paths away from it). Any other host (localhost, a
 * single-host installation) serves both, so there the path decides.
 */
export function uiSurface(host: string, pathname: string): UiSurface {
  if (AUTH_PATHS.includes(pathname)) return 'auth';
  const name = host.trim().toLowerCase();
  if (name.startsWith('admin.')) return 'console';
  if (name.startsWith('app.')) return 'app';
  return isConsolePath(pathname) || isLegacyAdminPath(pathname) ? 'console' : 'app';
}

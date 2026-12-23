/** The two interfaces this app serves; each has its own list of enabled languages. */
export type UiSurface = 'app' | 'console';

/** Set by middleware.ts on every page request (a value sent by the browser is overwritten). */
export const SURFACE_HEADER = 'x-bf-surface';

export const isConsolePath = (pathname: string) => pathname === '/console' || pathname.startsWith('/console/');

const isLegacyAdminPath = (pathname: string) =>
  pathname === '/dashboard/admin' || pathname.startsWith('/dashboard/admin/');

/**
 * `admin.<domain>` is the operator console on every path, its login page included, and `app.<domain>`
 * never is (middleware.ts redirects console paths away from it). Any other host (localhost, a
 * single-host installation) serves both, so there the path decides.
 */
export function uiSurface(host: string, pathname: string): UiSurface {
  const name = host.trim().toLowerCase();
  if (name.startsWith('admin.')) return 'console';
  if (name.startsWith('app.')) return 'app';
  return isConsolePath(pathname) || isLegacyAdminPath(pathname) ? 'console' : 'app';
}

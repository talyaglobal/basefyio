/**
 * Where a project's hosted login page lives (#365): the page social sign-in, passkeys and
 * authenticator-app setup run on. It is served per sign-in, so an app never links to a fixed
 * page: it asks the API (or the SDK) to start one and is sent there.
 */
export interface HostedLoginInfo {
  /** The login page's origin and realm path, e.g. https://auth.example.com/realms/<realm>. */
  pageBase: string;
  /** Host name passkeys are bound to. */
  host: string;
  /** API route that starts a sign-in and answers `{ url }` for this one attempt. */
  startUrl: (provider: string) => string;
}

export function hostedLoginInfo(conn: { keycloakUrl?: string | null; keycloakRealm?: string | null; restUrl?: string | null }): HostedLoginInfo | null {
  const base = String(conn.keycloakUrl ?? '').replace(/\/+$/, '');
  const realm = String(conn.keycloakRealm ?? '').trim();
  const rest = String(conn.restUrl ?? '').replace(/\/+$/, '');
  if (!base || !realm || !rest) return null;
  let host = '';
  try {
    host = new URL(base).host;
  } catch {
    return null;
  }
  return {
    pageBase: `${base}/realms/${encodeURIComponent(realm)}`,
    host,
    startUrl: (provider) => `${rest}/auth/signin/${encodeURIComponent(provider)}?redirect_to=`,
  };
}

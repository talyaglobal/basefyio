/** An https (or local http) OpenID Connect authorization URL, nothing else. */
export function isKeycloakAuthUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    return (u.protocol === 'https:' || (local && u.protocol === 'http:')) && u.pathname.endsWith('/protocol/openid-connect/auth');
  } catch {
    return false;
  }
}

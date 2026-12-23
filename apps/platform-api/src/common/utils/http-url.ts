/**
 * An http(s) URL, normalised: scheme added when missing, no credentials, a dotted host,
 * no fragment, at most `maxLength` characters. `host` restricts the domain (github.com, linkedin.com).
 */
export function normaliseUrl(raw: string, host?: string, maxLength = 300): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s.replace(/^\/+/, '')}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || h.endsWith('.')) return null;
  if (host && h !== host && !h.endsWith(`.${host}`)) return null;
  u.hash = '';
  const out = u.toString();
  return out.length <= maxLength ? out : null;
}

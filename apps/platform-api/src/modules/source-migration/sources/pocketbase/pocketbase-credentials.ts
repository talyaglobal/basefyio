import { isAllowedSourcePort, type SourceTls } from '../../net/safe-dial';

/**
 * What a user gives to reach a PocketBase source: the server's address (https only, optionally under a path when a
 * proxy serves PocketBase there) and a superuser login (email and password) or a superuser token. Listing every
 * collection and reading every record needs a superuser: PocketBase has no read-only administrator, so the migration
 * only ever reads (GET), apart from the one sign-in request.
 *
 * The address is checked here (https, a host name or address, a port, a plain path, nothing else); the dialer checks
 * where the name points on every request.
 */

export interface PocketbaseCredentials {
  /** "https://host[:port][/prefix]", normalised, without a trailing slash. */
  url: string;
  host: string;
  port: number;
  /** A superuser's email and password, or a superuser token (never both). */
  email?: string;
  password?: string;
  token?: string;
  tls: SourceTls;
}

export interface PocketbaseConnectionInput {
  url?: string;
  email?: string;
  password?: string;
  token?: string;
  trustCertificate?: boolean;
  caCertificate?: string;
}

export class PocketbaseCredentialsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PocketbaseCredentialsError';
  }
}

export const MAX_URL_LENGTH = 512;
export const MAX_CA_CERTIFICATE_BYTES = 16 * 1024;
export const MAX_TOKEN_LENGTH = 4096;
const MAX_EMAIL = 254;
const MAX_PASSWORD = 1024;

const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?|\[[0-9A-Fa-f:.]+\]|[0-9.]+)$/;
const PATH_RE = /^(?:\/[A-Za-z0-9._~-]+)*$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;
const TOKEN_RE = /^[A-Za-z0-9_.-]+$/;
const PEM_RE = /^(?:\s*-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*)+$/;

function hasControl(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(s);
}

/** The server's address as the migration uses it: `https://host[:port][/prefix]`. */
export function parsePocketbaseUrl(raw: string): { url: string; host: string; port: number } {
  const text = String(raw ?? '').trim();
  if (!text) throw new PocketbaseCredentialsError('Enter the address of the PocketBase server (https://...).');
  if (text.length > MAX_URL_LENGTH || hasControl(text)) throw new PocketbaseCredentialsError('The address is not valid.');
  if (/^http:\/\//i.test(text)) throw new PocketbaseCredentialsError('The migration always connects over TLS: use an https:// address.');
  if (!/^https:\/\//i.test(text)) throw new PocketbaseCredentialsError('The address must start with https://.');
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    throw new PocketbaseCredentialsError('The address is not valid.');
  }
  if (u.username || u.password) throw new PocketbaseCredentialsError('Put the login in its own fields, not in the address.');
  if (u.search || u.hash || text.includes('?') || text.includes('#')) throw new PocketbaseCredentialsError('The address cannot have a query (?...) or a fragment (#...).');
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253 || !HOST_RE.test(host)) throw new PocketbaseCredentialsError('The address has no valid host name.');
  const port = u.port ? Number(u.port) : 443;
  if (!Number.isInteger(port) || !(port === 443 || (port >= 1024 && port <= 65535))) {
    throw new PocketbaseCredentialsError('The port must be 443 or a number from 1024 to 65535.');
  }
  if (!isAllowedSourcePort(port)) throw new PocketbaseCredentialsError(`Port ${port} is not allowed.`);
  // The dashboard ("/_/") and API ("/api") paths are the server's own: what is in front of them is the prefix.
  let path = u.pathname.replace(/\/+$/, '');
  path = path.replace(/\/_$/, '').replace(/\/api$/, '');
  if (path.length > 200 || !PATH_RE.test(path)) throw new PocketbaseCredentialsError('The address path may only hold letters, digits, ".", "_", "~", "-" and "/".');
  // `host` keeps the brackets of an IPv6 address here (URL's hostname), as a URL needs them.
  const origin = `https://${host}${port === 443 ? '' : `:${port}`}`;
  return { url: `${origin}${path}`, host: host.replace(/^\[|\]$/g, ''), port };
}

function checkCa(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const pem = String(raw);
  if (Buffer.byteLength(pem) > MAX_CA_CERTIFICATE_BYTES || !PEM_RE.test(pem)) {
    throw new PocketbaseCredentialsError('The CA certificate must be PEM text (-----BEGIN CERTIFICATE----- ...), at most 16 KB.');
  }
  return [pem.trim()];
}

function login(input: { email?: unknown; password?: unknown; token?: unknown }): Pick<PocketbaseCredentials, 'email' | 'password' | 'token'> {
  const email = typeof input.email === 'string' ? input.email.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  const token = typeof input.token === 'string' ? input.token.trim() : '';
  if (token && (email || password)) throw new PocketbaseCredentialsError('Give either a superuser email and password or a token, not both.');
  if (token) {
    if (token.length > MAX_TOKEN_LENGTH || !TOKEN_RE.test(token)) throw new PocketbaseCredentialsError('The token is not valid.');
    return { token };
  }
  if (!email || email.length > MAX_EMAIL || hasControl(email) || !EMAIL_RE.test(email)) {
    throw new PocketbaseCredentialsError('Enter the email of a PocketBase superuser (or a superuser token).');
  }
  if (!password) throw new PocketbaseCredentialsError('Enter the password of the superuser.');
  if (password.length > MAX_PASSWORD || password.includes('\u0000')) throw new PocketbaseCredentialsError('The password is too long.');
  return { email, password };
}

/** The credentials a request describes, checked. */
export function pocketbaseCredentialsFromInput(input: PocketbaseConnectionInput): PocketbaseCredentials {
  const where = parsePocketbaseUrl(String(input?.url ?? ''));
  const ca = checkCa(input.caCertificate);
  return {
    ...where,
    ...login(input),
    tls: {
      ...(ca ? { ca } : {}),
      ...(input.trustCertificate === true ? { trustCertificate: true } : {}),
    },
  };
}

/** `email@host[:port][/prefix]` or `token@...`: what logs and the console may show. Never the password or token. */
export function describePocketbaseCredentials(c: Pick<PocketbaseCredentials, 'url' | 'email' | 'token'>): string {
  return `${c.email ?? 'token'}@${c.url.replace(/^https:\/\//, '')}`;
}

export function pocketbaseSecrets(c: Pick<PocketbaseCredentials, 'password' | 'token'>): string[] {
  return [c.password, c.token].filter((s): s is string => typeof s === 'string' && s !== '');
}

/** Sealed form for the job and the probe queue (JSON, then encrypted by the caller). */
export function serializePocketbaseCredentials(c: PocketbaseCredentials): string {
  return JSON.stringify({ u: c.url, e: c.email, w: c.password, k: c.token, t: c.tls });
}

export function deserializePocketbaseCredentials(text: string): PocketbaseCredentials {
  const o = JSON.parse(text);
  return pocketbaseCredentialsFromInput({
    url: String(o.u ?? ''),
    ...(o.k ? { token: String(o.k) } : { email: String(o.e ?? ''), password: String(o.w ?? '') }),
    ...(o.t?.trustCertificate === true ? { trustCertificate: true } : {}),
    ...(Array.isArray(o.t?.ca) && o.t.ca.length ? { caCertificate: o.t.ca.map(String).join('\n') } : {}),
  });
}

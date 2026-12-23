import { isAllowedSourcePort, type SourceTls } from '../../net/safe-dial';

/**
 * What a user gives to reach an Appwrite source: the endpoint (Appwrite Cloud or a self-hosted server, https only),
 * the project ID, an API key and, optionally, one database ID. The key is sent as `X-Appwrite-Key` with every
 * request; the migration only ever sends GET requests, so a key with the read scopes alone is enough.
 *
 * The address is checked here (https, a host name or address, a port, a plain path, nothing else); the dialer checks
 * where the name points on every request.
 */

export interface AppwriteCredentials {
  /** "https://host[:port][/prefix]", normalised, without the trailing "/v1" and without a trailing slash. */
  url: string;
  host: string;
  port: number;
  projectId: string;
  apiKey: string;
  /** One database; absent: every database of the project. */
  databaseId?: string;
  tls: SourceTls;
}

export interface AppwriteConnectionInput {
  endpoint?: string;
  projectId?: string;
  apiKey?: string;
  databaseId?: string;
  trustCertificate?: boolean;
  caCertificate?: string;
}

export class AppwriteCredentialsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AppwriteCredentialsError';
  }
}

export const MAX_URL_LENGTH = 512;
export const MAX_CA_CERTIFICATE_BYTES = 16 * 1024;
export const MAX_API_KEY_LENGTH = 4096;
export const MAX_APPWRITE_ID_LENGTH = 36;

const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?|\[[0-9A-Fa-f:.]+\]|[0-9.]+)$/;
const PATH_RE = /^(?:\/[A-Za-z0-9._~-]+)*$/;
/** Appwrite's custom IDs: up to 36 of a-z, A-Z, 0-9, ".", "-", "_", not starting with a special character. */
export const APPWRITE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;
const KEY_RE = /^[A-Za-z0-9_.-]+$/;
const PEM_RE = /^(?:\s*-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*)+$/;

function hasControl(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(s);
}

/** The endpoint as the migration uses it: `https://host[:port][/prefix]`, the API's own "/v1" dropped. */
export function parseAppwriteEndpoint(raw: string): { url: string; host: string; port: number } {
  const text = String(raw ?? '').trim();
  if (!text) throw new AppwriteCredentialsError('Enter the Appwrite endpoint (https://.../v1).');
  if (text.length > MAX_URL_LENGTH || hasControl(text)) throw new AppwriteCredentialsError('The endpoint is not valid.');
  if (/^http:\/\//i.test(text)) throw new AppwriteCredentialsError('The migration always connects over TLS: use an https:// endpoint.');
  if (!/^https:\/\//i.test(text)) throw new AppwriteCredentialsError('The endpoint must start with https://.');
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    throw new AppwriteCredentialsError('The endpoint is not valid.');
  }
  if (u.username || u.password) throw new AppwriteCredentialsError('Put the API key in its own field, not in the endpoint.');
  if (u.search || u.hash || text.includes('?') || text.includes('#')) throw new AppwriteCredentialsError('The endpoint cannot have a query (?...) or a fragment (#...).');
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253 || !HOST_RE.test(host)) throw new AppwriteCredentialsError('The endpoint has no valid host name.');
  const port = u.port ? Number(u.port) : 443;
  if (!Number.isInteger(port) || !(port === 443 || (port >= 1024 && port <= 65535))) {
    throw new AppwriteCredentialsError('The port must be 443 or a number from 1024 to 65535.');
  }
  if (!isAllowedSourcePort(port)) throw new AppwriteCredentialsError(`Port ${port} is not allowed.`);
  const path = u.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');
  if (path.length > 200 || !PATH_RE.test(path)) throw new AppwriteCredentialsError('The endpoint path may only hold letters, digits, ".", "_", "~", "-" and "/".');
  const origin = `https://${host}${port === 443 ? '' : `:${port}`}`;
  return { url: `${origin}${path}`, host: host.replace(/^\[|\]$/g, ''), port };
}

function checkCa(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const pem = String(raw);
  if (Buffer.byteLength(pem) > MAX_CA_CERTIFICATE_BYTES || !PEM_RE.test(pem)) {
    throw new AppwriteCredentialsError('The CA certificate must be PEM text (-----BEGIN CERTIFICATE----- ...), at most 16 KB.');
  }
  return [pem.trim()];
}

function checkId(raw: unknown, what: string): string {
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (!id) throw new AppwriteCredentialsError(`Enter the ${what}.`);
  if (!APPWRITE_ID_RE.test(id)) throw new AppwriteCredentialsError(`The ${what} is not an Appwrite ID (up to 36 letters, digits, ".", "-" or "_").`);
  return id;
}

/** The credentials a request describes, checked. */
export function appwriteCredentialsFromInput(input: AppwriteConnectionInput): AppwriteCredentials {
  const where = parseAppwriteEndpoint(String(input?.endpoint ?? ''));
  const projectId = checkId(input.projectId, 'project ID');
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (!apiKey) throw new AppwriteCredentialsError('Enter an API key of the project.');
  if (apiKey.length > MAX_API_KEY_LENGTH || !KEY_RE.test(apiKey)) throw new AppwriteCredentialsError('The API key is not valid.');
  const databaseRaw = typeof input.databaseId === 'string' ? input.databaseId.trim() : '';
  const ca = checkCa(input.caCertificate);
  return {
    ...where,
    projectId,
    apiKey,
    ...(databaseRaw ? { databaseId: checkId(databaseRaw, 'database ID') } : {}),
    tls: {
      ...(ca ? { ca } : {}),
      ...(input.trustCertificate === true ? { trustCertificate: true } : {}),
    },
  };
}

/** `project@host[:port][/prefix][/database]`: what logs and the console may show. Never the key. */
export function describeAppwriteCredentials(c: Pick<AppwriteCredentials, 'url' | 'projectId' | 'databaseId'>): string {
  return `${c.projectId}@${c.url.replace(/^https:\/\//, '')}${c.databaseId ? `/${c.databaseId}` : ''}`;
}

export function appwriteSecrets(c: Pick<AppwriteCredentials, 'apiKey'>): string[] {
  return c.apiKey ? [c.apiKey] : [];
}

/** Sealed form for the job and the probe queue (JSON, then encrypted by the caller). */
export function serializeAppwriteCredentials(c: AppwriteCredentials): string {
  return JSON.stringify({ u: c.url, p: c.projectId, k: c.apiKey, d: c.databaseId, t: c.tls });
}

export function deserializeAppwriteCredentials(text: string): AppwriteCredentials {
  const o = JSON.parse(text);
  return appwriteCredentialsFromInput({
    endpoint: String(o.u ?? ''),
    projectId: String(o.p ?? ''),
    apiKey: String(o.k ?? ''),
    ...(o.d ? { databaseId: String(o.d) } : {}),
    ...(o.t?.trustCertificate === true ? { trustCertificate: true } : {}),
    ...(Array.isArray(o.t?.ca) && o.t.ca.length ? { caCertificate: o.t.ca.map(String).join('\n') } : {}),
  });
}

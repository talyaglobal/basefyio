import { isAllowedSourcePort, type SourceTls } from '../../net/safe-dial';

/**
 * What a user gives to reach a PostgreSQL source: a connection string or separate fields (plan: migration-sources,
 * section 2(a)). Only host, port, database, user, password and `sslmode` are read from a connection string; every
 * other parameter (sslrootcert, sslkey, passfile, service, options, host lists, ...) is ignored, so a string can
 * never make this process read a local file, pick a socket, or set a server option. Nothing here is ever passed to
 * a driver as a string: the dialer gets the checked parts.
 */

export interface PostgresCredentials {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  tls: SourceTls;
}

export interface PostgresConnectionInput {
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  trustCertificate?: boolean;
  caCertificate?: string;
}

export class PostgresCredentialsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PostgresCredentialsError';
  }
}

export const MAX_CONNECTION_STRING_LENGTH = 2048;
export const MAX_CA_CERTIFICATE_BYTES = 16 * 1024;
const MAX_IDENT = 63;
const MAX_PASSWORD = 1024;

/** A host name or an address literal: letters, digits, dots, dashes, colons for IPv6. No paths (unix sockets). */
const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?|\[?[0-9A-Fa-f:.]+\]?)$/;
/** One PEM certificate block (or several), nothing else. */
const PEM_RE = /^(?:\s*-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*)+$/;

function hasControl(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(s);
}

function checkHost(raw: string): string {
  const host = raw.trim().replace(/^\[|\]$/g, '');
  if (!host || host.length > 253 || !HOST_RE.test(host) || host.startsWith('/')) {
    throw new PostgresCredentialsError('Enter the server host name or address.');
  }
  return host.toLowerCase().replace(/\.$/, '');
}

function checkPort(raw: unknown): number {
  const port = raw === undefined || raw === null || raw === '' ? 5432 : Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new PostgresCredentialsError('The port must be a number from 1 to 65535.');
  if (!isAllowedSourcePort(port)) throw new PostgresCredentialsError(`Port ${port} is not allowed.`);
  return port;
}

function checkIdent(raw: string | undefined, what: 'user' | 'database'): string {
  const v = String(raw ?? '');
  if (!v || v.length > MAX_IDENT || hasControl(v)) {
    throw new PostgresCredentialsError(what === 'user' ? 'Enter the user name.' : 'Enter the database name.');
  }
  return v;
}

function checkPassword(raw: string | undefined): string {
  const v = String(raw ?? '');
  if (v.length > MAX_PASSWORD || v.includes('\u0000')) throw new PostgresCredentialsError('The password is too long.');
  return v;
}

function checkCa(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const pem = String(raw);
  if (Buffer.byteLength(pem) > MAX_CA_CERTIFICATE_BYTES || !PEM_RE.test(pem)) {
    throw new PostgresCredentialsError('The CA certificate must be PEM text (-----BEGIN CERTIFICATE----- ...), at most 16 KB.');
  }
  return [pem.trim()];
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new PostgresCredentialsError('The connection string is not valid.');
  }
}

/** sslmode values that ask for a connection without TLS: refused, since a source is never read in the clear. */
const PLAIN_SSLMODES = new Set(['disable']);

/**
 * Parse `postgres://user:password@host:port/database?sslmode=...` by hand: no URL class quirks, one host only.
 */
export function parseConnectionString(raw: string): Omit<PostgresCredentials, 'tls'> {
  const s = String(raw ?? '').trim();
  if (!s || s.length > MAX_CONNECTION_STRING_LENGTH || hasControl(s)) {
    throw new PostgresCredentialsError('The connection string is not valid.');
  }
  const m = /^postgres(?:ql)?:\/\/([^/?#]*)(?:\/([^?#]*))?(?:\?([^#]*))?(?:#.*)?$/i.exec(s);
  if (!m) throw new PostgresCredentialsError('The connection string must start with postgresql:// or postgres://.');
  const authority = m[1];
  const at = authority.lastIndexOf('@');
  const userinfo = at >= 0 ? authority.slice(0, at) : '';
  const hostport = at >= 0 ? authority.slice(at + 1) : authority;
  if (!hostport) throw new PostgresCredentialsError('The connection string has no host.');
  if (hostport.includes(',')) throw new PostgresCredentialsError('Give one host: lists of hosts are not supported.');

  let hostPart = hostport;
  let portPart: string | undefined;
  if (hostport.startsWith('[')) {
    const end = hostport.indexOf(']');
    if (end < 0) throw new PostgresCredentialsError('The connection string is not valid.');
    hostPart = hostport.slice(0, end + 1);
    const rest = hostport.slice(end + 1);
    if (rest) {
      if (!rest.startsWith(':')) throw new PostgresCredentialsError('The connection string is not valid.');
      portPart = rest.slice(1);
    }
  } else {
    const colon = hostport.lastIndexOf(':');
    if (colon >= 0) {
      hostPart = hostport.slice(0, colon);
      portPart = hostport.slice(colon + 1);
    }
  }
  const host = checkHost(decode(hostPart));
  if (portPart !== undefined && !/^\d{1,5}$/.test(portPart)) throw new PostgresCredentialsError('The port must be a number from 1 to 65535.');
  const port = checkPort(portPart);

  const colon = userinfo.indexOf(':');
  const user = decode(colon >= 0 ? userinfo.slice(0, colon) : userinfo);
  const password = colon >= 0 ? decode(userinfo.slice(colon + 1)) : '';

  const params = new Map<string, string>();
  for (const pair of (m[3] ?? '').split('&').filter(Boolean)) {
    const eq = pair.indexOf('=');
    const k = decode(eq >= 0 ? pair.slice(0, eq) : pair).toLowerCase();
    const v = decode(eq >= 0 ? pair.slice(eq + 1) : '');
    params.set(k, v);
  }
  // A `host` or `port` parameter would override the authority in libpq; one place only, so they are refused.
  if (params.has('host') || params.has('hostaddr') || params.has('port')) {
    throw new PostgresCredentialsError('Put the host and port in the address part of the connection string, not in its parameters.');
  }
  if (PLAIN_SSLMODES.has((params.get('sslmode') ?? '').toLowerCase())) {
    throw new PostgresCredentialsError('This migration always connects over TLS; remove sslmode=disable and enable TLS on the server.');
  }

  const dbPath = m[2] ? decode(m[2]) : '';
  const named = dbPath || params.get('dbname') || '';
  return {
    host,
    port,
    user: checkIdent(user || params.get('user'), 'user'),
    password: checkPassword(password || params.get('password') || ''),
    // No database in the string: '' (the validate lists the server's databases; a start needs one). libpq's own
    // default, the database named like the user, is not assumed.
    database: named ? checkIdent(named, 'database') : '',
  };
}

export interface CredentialsOptions {
  /**
   * A validate may name no database: it then lists the databases on the server (database '' in the result). A start,
   * a start check and the job never do: without this an empty database is refused.
   */
  allowNoDatabase?: boolean;
}

/** The database to use, or '' when none is given and that is allowed. */
function finalDatabase(raw: string | undefined, opts: CredentialsOptions): string {
  const v = String(raw ?? '');
  if (v === '') {
    if (opts.allowNoDatabase) return '';
    throw new PostgresCredentialsError('Enter the database name.');
  }
  return checkIdent(v, 'database');
}

/**
 * The credentials a request describes, checked. Connection string and separate fields are exclusive, except the
 * database: one picked from the list may come next to a string that names none (or names the same one).
 */
export function credentialsFromInput(input: PostgresConnectionInput, opts: CredentialsOptions = {}): PostgresCredentials {
  const hasString = typeof input.connectionString === 'string' && input.connectionString.trim() !== '';
  const hasFields = [input.host, input.user, input.password].some((v) => typeof v === 'string' && v !== '') || input.port != null;
  const givenDb = typeof input.database === 'string' ? input.database : '';
  if (hasString && hasFields) {
    throw new PostgresCredentialsError('Give either a connection string or the separate fields, not both.');
  }
  const ca = checkCa(input.caCertificate);
  const tls: PostgresCredentials['tls'] = {
    ...(ca ? { ca } : {}),
    ...(input.trustCertificate === true ? { trustCertificate: true } : {}),
  };
  if (hasString) {
    const parsed = parseConnectionString(input.connectionString!);
    if (parsed.database && givenDb && givenDb !== parsed.database) {
      throw new PostgresCredentialsError('The connection string already names a database; leave the database field empty or remove it from the string.');
    }
    return { ...parsed, database: finalDatabase(parsed.database || givenDb, opts), tls };
  }
  if (!input.host) throw new PostgresCredentialsError('Enter a connection string, or the host, user and password.');
  return {
    host: checkHost(input.host),
    port: checkPort(input.port),
    user: checkIdent(input.user, 'user'),
    password: checkPassword(input.password),
    database: finalDatabase(givenDb, opts),
    tls,
  };
}

/** `user@host:port/database`: what logs and the console may show. Never the password. */
export function describeCredentials(c: Pick<PostgresCredentials, 'user' | 'host' | 'port' | 'database'>): string {
  const host = c.host.includes(':') ? `[${c.host}]` : c.host;
  return `${c.user}@${host}:${c.port}${c.database ? `/${c.database}` : ''}`;
}

/** Sealed form for the job (JSON, then encrypted by the caller). */
export function serializeCredentials(c: PostgresCredentials): string {
  return JSON.stringify({ h: c.host, p: c.port, d: c.database, u: c.user, w: c.password, t: c.tls });
}

export function deserializeCredentials(text: string, opts: CredentialsOptions = {}): PostgresCredentials {
  const o = JSON.parse(text);
  return {
    host: checkHost(String(o.h)),
    port: checkPort(o.p),
    database: finalDatabase(o.d === undefined || o.d === null ? '' : String(o.d), opts),
    user: checkIdent(o.u, 'user'),
    password: checkPassword(o.w),
    tls: {
      ...(Array.isArray(o.t?.ca) ? { ca: o.t.ca.map(String) } : {}),
      ...(o.t?.trustCertificate === true ? { trustCertificate: true } : {}),
    },
  };
}

import { isAllowedSourcePort, type SourceTls } from '../../net/safe-dial';

/**
 * What a user gives to reach a MySQL source (MySQL, MariaDB, PlanetScale and other MySQL-compatible hosts): a
 * `mysql://` connection string or separate fields. Only user, password, host, port, database and the TLS mode are
 * read from a string; every other parameter is ignored, so a string can never pick a socket, a local file
 * (LOCAL INFILE), a plugin or a server option. The driver never sees a string: the dialer gets the checked parts.
 */

export interface MysqlCredentials {
  host: string;
  port: number;
  /** The database (schema) to copy. */
  database: string;
  user: string;
  password: string;
  tls: SourceTls;
}

export interface MysqlConnectionInput {
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  trustCertificate?: boolean;
  caCertificate?: string;
}

export class MysqlCredentialsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MysqlCredentialsError';
  }
}

export const MAX_CONNECTION_STRING_LENGTH = 2048;
export const MAX_CA_CERTIFICATE_BYTES = 16 * 1024;
export const DEFAULT_MYSQL_PORT = 3306;
/** MySQL: user names up to 32 characters, database names up to 64; a little room for hosted prefixes. */
const MAX_USER = 128;
const MAX_DATABASE = 64;
const MAX_PASSWORD = 1024;

const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?|\[?[0-9A-Fa-f:.]+\]?)$/;
const PEM_RE = /^(?:\s*-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*)+$/;

function hasControl(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(s);
}

function checkHost(raw: string): string {
  const host = String(raw ?? '').trim().replace(/^\[|\]$/g, '');
  if (!host || host.length > 253 || !HOST_RE.test(host) || host.startsWith('/')) {
    throw new MysqlCredentialsError('Enter the server host name or address.');
  }
  return host.toLowerCase().replace(/\.$/, '');
}

function checkPort(raw: unknown): number {
  const port = raw === undefined || raw === null || raw === '' ? DEFAULT_MYSQL_PORT : Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new MysqlCredentialsError('The port must be a number from 1 to 65535.');
  if (!isAllowedSourcePort(port)) throw new MysqlCredentialsError(`Port ${port} is not allowed.`);
  return port;
}

function checkUser(raw: string | undefined): string {
  const v = String(raw ?? '');
  if (!v || v.length > MAX_USER || hasControl(v)) throw new MysqlCredentialsError('Enter the user name.');
  return v;
}

/** A database name MySQL can have: 1 to 64 characters, no control characters, no "/" "\" "." (file-system names). */
function checkDatabase(raw: string | undefined): string {
  const v = String(raw ?? '');
  if (!v || v.length > MAX_DATABASE || hasControl(v) || /[/\\.]/.test(v) || v.trim() !== v) {
    throw new MysqlCredentialsError('Enter the name of the database to copy.');
  }
  return v;
}

function checkPassword(raw: string | undefined): string {
  const v = String(raw ?? '');
  if (v.length > MAX_PASSWORD || v.includes('\u0000')) throw new MysqlCredentialsError('The password is too long.');
  return v;
}

function checkCa(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const pem = String(raw);
  if (Buffer.byteLength(pem) > MAX_CA_CERTIFICATE_BYTES || !PEM_RE.test(pem)) {
    throw new MysqlCredentialsError('The CA certificate must be PEM text (-----BEGIN CERTIFICATE----- ...), at most 16 KB.');
  }
  return [pem.trim()];
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new MysqlCredentialsError('The connection string is not valid.');
  }
}

/** TLS modes that ask for a connection in the clear: refused, since a source is never read without TLS. */
const PLAIN_TLS_MODES = new Set(['disabled', 'disable', 'false', 'off', '0']);

/** Parse `mysql://user:password@host:port/database?ssl-mode=...` by hand: no URL class quirks, one host only. */
export function parseConnectionString(raw: string): Omit<MysqlCredentials, 'tls'> {
  const s = String(raw ?? '').trim();
  if (!s || s.length > MAX_CONNECTION_STRING_LENGTH || hasControl(s)) {
    throw new MysqlCredentialsError('The connection string is not valid.');
  }
  const m = /^(?:mysql|mariadb):\/\/([^/?#]*)(?:\/([^?#]*))?(?:\?([^#]*))?(?:#.*)?$/i.exec(s);
  if (!m) throw new MysqlCredentialsError('The connection string must start with mysql:// or mariadb://.');
  const authority = m[1];
  const at = authority.lastIndexOf('@');
  const userinfo = at >= 0 ? authority.slice(0, at) : '';
  const hostport = at >= 0 ? authority.slice(at + 1) : authority;
  if (!hostport) throw new MysqlCredentialsError('The connection string has no host.');
  if (hostport.includes(',')) throw new MysqlCredentialsError('Give one host: lists of hosts are not supported.');

  let hostPart = hostport;
  let portPart: string | undefined;
  if (hostport.startsWith('[')) {
    const end = hostport.indexOf(']');
    if (end < 0) throw new MysqlCredentialsError('The connection string is not valid.');
    hostPart = hostport.slice(0, end + 1);
    const rest = hostport.slice(end + 1);
    if (rest) {
      if (!rest.startsWith(':')) throw new MysqlCredentialsError('The connection string is not valid.');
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
  if (portPart !== undefined && !/^\d{1,5}$/.test(portPart)) throw new MysqlCredentialsError('The port must be a number from 1 to 65535.');
  const port = checkPort(portPart);

  const colon = userinfo.indexOf(':');
  const user = decode(colon >= 0 ? userinfo.slice(0, colon) : userinfo);
  const password = colon >= 0 ? decode(userinfo.slice(colon + 1)) : '';

  const params = new Map<string, string>();
  for (const pair of (m[3] ?? '').split('&').filter(Boolean)) {
    const eq = pair.indexOf('=');
    const k = decode(eq >= 0 ? pair.slice(0, eq) : pair).toLowerCase().replace(/_/g, '-');
    params.set(k, decode(eq >= 0 ? pair.slice(eq + 1) : ''));
  }
  for (const key of ['ssl-mode', 'sslmode', 'ssl', 'tls', 'use-ssl']) {
    if (PLAIN_TLS_MODES.has((params.get(key) ?? '').trim().toLowerCase())) {
      throw new MysqlCredentialsError('This migration always connects over TLS; remove the setting that turns TLS off and enable TLS on the server.');
    }
  }
  if (params.has('host') || params.has('port') || params.has('socket') || params.has('socketpath')) {
    throw new MysqlCredentialsError('Put the host and port in the address part of the connection string, not in its parameters.');
  }

  const dbPath = m[2] ? decode(m[2]) : '';
  const named = dbPath || params.get('database') || params.get('dbname') || '';
  return {
    host,
    port,
    user: checkUser(user || params.get('user')),
    password: checkPassword(password || params.get('password') || ''),
    // No database in the string: '' (the validate lists the server's databases; a start needs one).
    database: named ? checkDatabase(named) : '',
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
  if (v === '' && opts.allowNoDatabase) return '';
  return checkDatabase(v);
}

/**
 * The credentials a request describes, checked. Connection string and separate fields are exclusive, except the
 * database: one picked from the list may come next to a string that names none (or names the same one).
 */
export function credentialsFromInput(input: MysqlConnectionInput, opts: CredentialsOptions = {}): MysqlCredentials {
  const hasString = typeof input.connectionString === 'string' && input.connectionString.trim() !== '';
  const hasFields = [input.host, input.user, input.password].some((v) => typeof v === 'string' && v !== '') || input.port != null;
  const givenDb = typeof input.database === 'string' ? input.database : '';
  if (hasString && hasFields) {
    throw new MysqlCredentialsError('Give either a connection string or the separate fields, not both.');
  }
  const ca = checkCa(input.caCertificate);
  const tls: SourceTls = {
    ...(ca ? { ca } : {}),
    ...(input.trustCertificate === true ? { trustCertificate: true } : {}),
  };
  if (hasString) {
    const parsed = parseConnectionString(input.connectionString!);
    if (parsed.database && givenDb && givenDb !== parsed.database) {
      throw new MysqlCredentialsError('The connection string already names a database; leave the database field empty or remove it from the string.');
    }
    return { ...parsed, database: finalDatabase(parsed.database || givenDb, opts), tls };
  }
  if (!input.host) throw new MysqlCredentialsError('Enter a connection string, or the host, user and password.');
  return {
    host: checkHost(input.host),
    port: checkPort(input.port),
    user: checkUser(input.user),
    password: checkPassword(input.password),
    database: finalDatabase(givenDb, opts),
    tls,
  };
}

/** `user@host:port/database`: what logs and the console may show. Never the password. */
export function describeCredentials(c: Pick<MysqlCredentials, 'user' | 'host' | 'port' | 'database'>): string {
  const host = c.host.includes(':') ? `[${c.host}]` : c.host;
  return `${c.user}@${host}:${c.port}${c.database ? `/${c.database}` : ''}`;
}

/** Sealed form for the job and the probe queue (JSON, then encrypted by the caller). */
export function serializeCredentials(c: MysqlCredentials): string {
  return JSON.stringify({ h: c.host, p: c.port, d: c.database, u: c.user, w: c.password, t: c.tls });
}

export function deserializeCredentials(text: string, opts: CredentialsOptions = {}): MysqlCredentials {
  const o = JSON.parse(text);
  return {
    host: checkHost(String(o.h)),
    port: checkPort(o.p),
    database: finalDatabase(o.d === undefined || o.d === null ? '' : String(o.d), opts),
    user: checkUser(o.u),
    password: checkPassword(o.w),
    tls: {
      ...(Array.isArray(o.t?.ca) ? { ca: o.t.ca.map(String) } : {}),
      ...(o.t?.trustCertificate === true ? { trustCertificate: true } : {}),
    },
  };
}

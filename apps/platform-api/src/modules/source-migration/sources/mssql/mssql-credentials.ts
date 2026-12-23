import { isAllowedSourcePort, type SourceTls } from '../../net/safe-dial';

/**
 * What a user gives to reach a Microsoft SQL Server source (SQL Server 2016 or newer, Azure SQL Database, Azure SQL
 * Managed Instance): a connection string or separate fields. Three string forms are read:
 *  - URL form: `mssql://user:password@host:port/database` or `sqlserver://user:password@host:port/database`;
 *  - JDBC form: `[jdbc:]sqlserver://host:port;databaseName=db;user=u;password=p`;
 *  - ADO.NET form: `Server=tcp:host,1433;Initial Catalog=db;User ID=u;Password=p;Encrypt=True`.
 * Only user, password, host, port and database are read; a setting that turns encryption off, a named instance, and
 * any sign-in other than a SQL Server login (Windows or Entra ID authentication) are refused; every other setting is
 * ignored, so a string can never pick an instance browser lookup, a local pipe, a different authentication or a
 * server option. A `TrustServerCertificate` setting in the string is ignored too: trusting the certificate is the
 * form's explicit checkbox only. The driver never sees a string: the dialer gets the checked parts.
 */

export interface MssqlCredentials {
  host: string;
  port: number;
  /** The database to copy (its tables in every schema). */
  database: string;
  user: string;
  password: string;
  tls: SourceTls;
}

export interface MssqlConnectionInput {
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  trustCertificate?: boolean;
  caCertificate?: string;
}

export class MssqlCredentialsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MssqlCredentialsError';
  }
}

export const MAX_CONNECTION_STRING_LENGTH = 2048;
export const MAX_CA_CERTIFICATE_BYTES = 16 * 1024;
export const DEFAULT_MSSQL_PORT = 1433;
/** SQL Server names (logins, databases) are at most 128 characters (sysname). */
const MAX_USER = 128;
const MAX_DATABASE = 128;
/** SQL Server passwords are at most 128 characters. */
const MAX_PASSWORD = 128;

const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?|\[?[0-9A-Fa-f:.]+\]?)$/;
const PEM_RE = /^(?:\s*-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*)+$/;

function hasControl(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(s);
}

const NAMED_INSTANCE = 'Give the port of the SQL Server instance instead of its instance name (host\\instance is not supported).';

function checkHost(raw: string): string {
  const text = String(raw ?? '').trim();
  if (text.includes('\\')) throw new MssqlCredentialsError(NAMED_INSTANCE);
  const host = text.replace(/^\[|\]$/g, '');
  if (!host || host.length > 253 || !HOST_RE.test(host) || host.startsWith('/')) {
    throw new MssqlCredentialsError('Enter the server host name or address.');
  }
  return host.toLowerCase().replace(/\.$/, '');
}

function checkPort(raw: unknown): number {
  const port = raw === undefined || raw === null || raw === '' ? DEFAULT_MSSQL_PORT : Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new MssqlCredentialsError('The port must be a number from 1 to 65535.');
  if (!isAllowedSourcePort(port)) throw new MssqlCredentialsError(`Port ${port} is not allowed.`);
  return port;
}

function checkUser(raw: string | undefined): string {
  const v = String(raw ?? '');
  if (!v || v.length > MAX_USER || hasControl(v)) throw new MssqlCredentialsError('Enter the user name of a SQL Server login.');
  return v;
}

/** A database name SQL Server can have: 1 to 128 characters, no control characters, no leading or trailing blank. */
function checkDatabase(raw: string | undefined): string {
  const v = String(raw ?? '');
  if (!v || v.length > MAX_DATABASE || hasControl(v) || v.trim() !== v) {
    throw new MssqlCredentialsError('Enter the name of the database to copy.');
  }
  return v;
}

/** A database named in a connection string, or '' when it names none (the validate lists them; a start needs one). */
function optionalDatabase(raw: string | undefined): string {
  return raw === undefined || raw === '' ? '' : checkDatabase(raw);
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

function checkPassword(raw: string | undefined): string {
  const v = String(raw ?? '');
  if (v.length > MAX_PASSWORD || v.includes('\u0000')) throw new MssqlCredentialsError('The password is too long (SQL Server passwords have at most 128 characters).');
  return v;
}

function checkCa(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const pem = String(raw);
  if (Buffer.byteLength(pem) > MAX_CA_CERTIFICATE_BYTES || !PEM_RE.test(pem)) {
    throw new MssqlCredentialsError('The CA certificate must be PEM text (-----BEGIN CERTIFICATE----- ...), at most 16 KB.');
  }
  return [pem.trim()];
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new MssqlCredentialsError('The connection string is not valid.');
  }
}

const NOT_VALID = 'The connection string is not valid.';
const PLAIN = 'This migration always connects with encryption; remove the setting that turns encryption off and enable encryption on the server.';
const SQL_LOGIN_ONLY = 'Only SQL Server logins (user name and password) are supported; Windows and Microsoft Entra ID sign-in are not.';

/** Encrypt values that ask for a connection in the clear (or let the server choose). */
const PLAIN_ENCRYPT = new Set(['false', 'no', 'off', '0', 'optional', 'disable', 'disabled']);

/** The checks every string form shares, on its key/value settings (keys lower case, blanks and `_` removed). */
function checkSettings(settings: Map<string, string>): void {
  const encrypt = settings.get('encrypt');
  if (encrypt !== undefined && PLAIN_ENCRYPT.has(encrypt.trim().toLowerCase())) throw new MssqlCredentialsError(PLAIN);
  const integrated = (settings.get('integratedsecurity') ?? settings.get('trustedconnection') ?? '').trim().toLowerCase();
  if (integrated && !['false', 'no', '0'].includes(integrated)) throw new MssqlCredentialsError(SQL_LOGIN_ONLY);
  const auth = (settings.get('authentication') ?? '').trim().toLowerCase();
  if (auth && auth !== 'sqlpassword' && auth !== 'sql password' && auth !== 'default') throw new MssqlCredentialsError(SQL_LOGIN_ONLY);
  if (settings.has('instancename') || settings.has('instance')) throw new MssqlCredentialsError(NAMED_INSTANCE);
  const multiSubnet = settings.has('multisubnetfailover') && !['false', 'no', '0'].includes((settings.get('multisubnetfailover') ?? '').trim().toLowerCase());
  if (settings.has('failoverpartner') || multiSubnet) {
    throw new MssqlCredentialsError('Give one server: failover partners and multi-subnet failover are not supported.');
  }
}

const settingKey = (k: string) => k.trim().toLowerCase().replace(/[\s_]/g, '');

/** `host`, `host,port`, `tcp:host,port`, `[v6]:port` (URL authority) split; refuses pipes, shared memory and instances. */
function splitServer(raw: string, separator: ',' | ':'): { host: string; port?: string } {
  let s = raw.trim();
  if (/^(?:np|lpc|admin):/i.test(s)) throw new MssqlCredentialsError('Connect over TCP: named pipes and shared memory are not supported.');
  s = s.replace(/^tcp:/i, '');
  if (s.includes('\\')) throw new MssqlCredentialsError(NAMED_INSTANCE);
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end < 0) throw new MssqlCredentialsError(NOT_VALID);
    const rest = s.slice(end + 1);
    if (rest && !(rest.startsWith(':') || rest.startsWith(','))) throw new MssqlCredentialsError(NOT_VALID);
    return { host: s.slice(0, end + 1), ...(rest ? { port: rest.slice(1) } : {}) };
  }
  const at = s.lastIndexOf(separator);
  // A bare IPv6 address has several colons and no port.
  if (separator === ':' && s.indexOf(':') !== at) return { host: s };
  if (at >= 0) return { host: s.slice(0, at), port: s.slice(at + 1) };
  return { host: s };
}

function portOf(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_MSSQL_PORT;
  if (!/^\d{1,5}$/.test(raw.trim())) throw new MssqlCredentialsError('The port must be a number from 1 to 65535.');
  return checkPort(raw.trim());
}

/** `Key=Value;Key2={value;with;semicolons}` as SQL Server connection strings write them; keys normalised. */
function parseKeyValues(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let i = 0;
  while (i < text.length) {
    while (i < text.length && (text[i] === ';' || text[i] === ' ')) i++;
    if (i >= text.length) break;
    const eq = text.indexOf('=', i);
    if (eq < 0) throw new MssqlCredentialsError(NOT_VALID);
    const key = settingKey(text.slice(i, eq));
    i = eq + 1;
    while (i < text.length && text[i] === ' ') i++;
    let value = '';
    const open = text[i];
    if (open === '{' || open === '"' || open === "'") {
      // A quoted value: the closing character doubled stands for itself.
      const close = open === '{' ? '}' : open;
      i++;
      for (;;) {
        if (i >= text.length) throw new MssqlCredentialsError(NOT_VALID);
        if (text[i] === close && text[i + 1] === close) {
          value += close;
          i += 2;
        } else if (text[i] === close) {
          i++;
          break;
        } else {
          value += text[i++];
        }
      }
      while (i < text.length && text[i] === ' ') i++;
      if (i < text.length && text[i] !== ';') throw new MssqlCredentialsError(NOT_VALID);
    } else {
      const end = text.indexOf(';', i);
      value = (end < 0 ? text.slice(i) : text.slice(i, end)).trim();
      i = end < 0 ? text.length : end;
    }
    if (!key) throw new MssqlCredentialsError(NOT_VALID);
    out.set(key, value);
  }
  return out;
}

const first = (m: Map<string, string>, keys: string[]) => {
  for (const k of keys) if (m.has(k)) return m.get(k);
  return undefined;
};

/** `Server=tcp:host,1433;Initial Catalog=db;User ID=u;Password=p` (what the Azure portal and .NET give). */
function parseAdoNet(text: string): Omit<MssqlCredentials, 'tls'> {
  const kv = parseKeyValues(text);
  checkSettings(kv);
  const server = first(kv, ['server', 'datasource', 'address', 'addr', 'networkaddress']);
  if (!server) throw new MssqlCredentialsError('The connection string has no server (Server=host,port).');
  if (server.includes(';') || /,.*,/.test(server)) throw new MssqlCredentialsError('Give one server.');
  const { host, port } = splitServer(server, ',');
  return {
    host: checkHost(host),
    port: portOf(port),
    user: checkUser(first(kv, ['userid', 'uid', 'user', 'username'])),
    password: checkPassword(first(kv, ['password', 'pwd']) ?? ''),
    database: optionalDatabase(first(kv, ['initialcatalog', 'database'])),
  };
}

/** `[jdbc:]sqlserver://host:port;databaseName=db;user=u;password=p`. */
function parseJdbc(rest: string): Omit<MssqlCredentials, 'tls'> {
  const semi = rest.indexOf(';');
  const serverPart = semi >= 0 ? rest.slice(0, semi) : rest;
  const kv = parseKeyValues(semi >= 0 ? rest.slice(semi + 1) : '');
  checkSettings(kv);
  if (kv.has('servername') || kv.has('portnumber') || kv.has('port')) {
    throw new MssqlCredentialsError('Put the host and port in the address part of the connection string, not in its settings.');
  }
  if (!serverPart) throw new MssqlCredentialsError('The connection string has no host.');
  const { host, port } = splitServer(serverPart, ':');
  return {
    host: checkHost(host),
    port: portOf(port),
    user: checkUser(first(kv, ['user', 'username', 'userid'])),
    password: checkPassword(first(kv, ['password']) ?? ''),
    database: optionalDatabase(first(kv, ['databasename', 'database'])),
  };
}

/** `mssql://user:password@host:port/database?encrypt=true`: by hand, one host only. */
function parseUrl(s: string, m: RegExpExecArray): Omit<MssqlCredentials, 'tls'> {
  const authority = m[1];
  const at = authority.lastIndexOf('@');
  const userinfo = at >= 0 ? authority.slice(0, at) : '';
  const hostport = at >= 0 ? authority.slice(at + 1) : authority;
  if (!hostport) throw new MssqlCredentialsError('The connection string has no host.');
  if (hostport.includes(',')) throw new MssqlCredentialsError('Give one host: lists of hosts are not supported.');
  const { host, port } = splitServer(decode(hostport), ':');

  const colon = userinfo.indexOf(':');
  const user = decode(colon >= 0 ? userinfo.slice(0, colon) : userinfo);
  const password = colon >= 0 ? decode(userinfo.slice(colon + 1)) : '';

  const params = new Map<string, string>();
  for (const pair of (m[3] ?? '').split('&').filter(Boolean)) {
    const eq = pair.indexOf('=');
    params.set(settingKey(decode(eq >= 0 ? pair.slice(0, eq) : pair)), decode(eq >= 0 ? pair.slice(eq + 1) : ''));
  }
  checkSettings(params);
  if (params.has('host') || params.has('server') || params.has('port')) {
    throw new MssqlCredentialsError('Put the host and port in the address part of the connection string, not in its parameters.');
  }
  // The database is the path; a path with a further "/" names an instance (mssql://host/instance/db).
  const path = m[2] ? decode(m[2]) : '';
  if (path.includes('/')) throw new MssqlCredentialsError(NAMED_INSTANCE);
  return {
    host: checkHost(host),
    port: portOf(port),
    user: checkUser(user || params.get('user') || params.get('userid') || params.get('username')),
    password: checkPassword(password || params.get('password') || ''),
    database: optionalDatabase(path || params.get('database') || params.get('databasename') || params.get('initialcatalog')),
  };
}

/** Parse a connection string in any of the three forms. */
export function parseConnectionString(raw: string): Omit<MssqlCredentials, 'tls'> {
  const s = String(raw ?? '').trim();
  if (!s || s.length > MAX_CONNECTION_STRING_LENGTH || hasControl(s)) throw new MssqlCredentialsError(NOT_VALID);
  const jdbc = /^(?:jdbc:)?sqlserver:\/\/([^/?#]*;.*)$/is.exec(s);
  if (jdbc) return parseJdbc(jdbc[1]);
  if (/^jdbc:/i.test(s)) {
    const plain = /^jdbc:sqlserver:\/\/([^;]*)$/i.exec(s);
    if (plain) return parseJdbc(plain[1]);
    throw new MssqlCredentialsError('The connection string must start with mssql:// or sqlserver://, or be Server=...;Database=...');
  }
  const url = /^(?:mssql|sqlserver):\/\/([^/?#]*)(?:\/([^?#]*))?(?:\?([^#]*))?(?:#.*)?$/i.exec(s);
  if (url) return parseUrl(s, url);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    throw new MssqlCredentialsError('The connection string must start with mssql:// or sqlserver://, or be Server=...;Database=...');
  }
  if (s.includes('=')) return parseAdoNet(s);
  throw new MssqlCredentialsError('The connection string must start with mssql:// or sqlserver://, or be Server=...;Database=...');
}

/**
 * The credentials a request describes, checked. Connection string and separate fields are exclusive, except the
 * database: one picked from the list may come next to a string that names none (or names the same one).
 */
export function credentialsFromInput(input: MssqlConnectionInput, opts: CredentialsOptions = {}): MssqlCredentials {
  const hasString = typeof input.connectionString === 'string' && input.connectionString.trim() !== '';
  const hasFields = [input.host, input.user, input.password].some((v) => typeof v === 'string' && v !== '') || input.port != null;
  const givenDb = typeof input.database === 'string' ? input.database : '';
  if (hasString && hasFields) {
    throw new MssqlCredentialsError('Give either a connection string or the separate fields, not both.');
  }
  const ca = checkCa(input.caCertificate);
  const tls: SourceTls = {
    ...(ca ? { ca } : {}),
    ...(input.trustCertificate === true ? { trustCertificate: true } : {}),
  };
  if (hasString) {
    const parsed = parseConnectionString(input.connectionString!);
    if (parsed.database && givenDb && givenDb !== parsed.database) {
      throw new MssqlCredentialsError('The connection string already names a database; leave the database field empty or remove it from the string.');
    }
    return { ...parsed, database: finalDatabase(parsed.database || givenDb, opts), tls };
  }
  if (!input.host) throw new MssqlCredentialsError('Enter a connection string, or the host, user and password.');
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
export function describeCredentials(c: Pick<MssqlCredentials, 'user' | 'host' | 'port' | 'database'>): string {
  const host = c.host.includes(':') ? `[${c.host}]` : c.host;
  return `${c.user}@${host}:${c.port}${c.database ? `/${c.database}` : ''}`;
}

/** Sealed form for the job and the probe queue (JSON, then encrypted by the caller). */
export function serializeCredentials(c: MssqlCredentials): string {
  return JSON.stringify({ h: c.host, p: c.port, d: c.database, u: c.user, w: c.password, t: c.tls });
}

export function deserializeCredentials(text: string, opts: CredentialsOptions = {}): MssqlCredentials {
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

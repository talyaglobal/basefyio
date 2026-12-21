import { isAllowedSourcePort, type SourceTls } from '../../net/safe-dial';

/**
 * What a user gives to reach a MongoDB source (plan: migration-sources, section 2(b)): a `mongodb://` or
 * `mongodb+srv://` connection string and the database to copy.
 *
 * The string is parsed here, by hand, and never handed to the driver. Only the hosts, the user name and password,
 * the database in the path and a short list of options are read; options that would change where or how we
 * connect are refused with a message (turning TLS off, skipping certificate checks, compression, proxies, files
 * read from this server, sign-in methods other than user name and password), and harmless client tuning
 * (`retryWrites`, `w`, `appName`, ...) is ignored. The driver gets only the checked parts (mongodb-source.ts).
 */

export interface MongoHost {
  host: string;
  port: number;
}

export type MongoAuthMechanism = 'SCRAM-SHA-1' | 'SCRAM-SHA-256';

export interface MongoCredentials {
  /** `mongodb+srv://`: the seed list comes from the SRV record of `srvHost`, resolved by us. */
  srv: boolean;
  /** The seeds as given (`mongodb://`), or the one SRV name with port 0 (`mongodb+srv://`). */
  hosts: MongoHost[];
  username: string;
  password: string;
  /** `authSource` from the string; the TXT record or the path database fill it in later, else `admin`. */
  authSource?: string;
  authMechanism?: MongoAuthMechanism;
  /** The database named in the string's path, if any (the default `authSource`). */
  pathDatabase?: string;
  /** The database to copy; `''` only on a validate that lists the server's databases (allowNoDatabase). */
  database: string;
  tls: SourceTls;
}

export interface MongoConnectionInput {
  connectionString?: string;
  database?: string;
  trustCertificate?: boolean;
  caCertificate?: string;
}

export class MongoCredentialsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MongoCredentialsError';
  }
}

export const MAX_MONGO_CONNECTION_STRING_LENGTH = 4096;
export const MAX_MONGO_CA_CERTIFICATE_BYTES = 16 * 1024;
/** Seeds read from a `mongodb://` list or an SRV answer. */
export const MAX_MONGO_SEEDS = 16;
const MAX_USER = 256;
const MAX_PASSWORD = 1024;
export const DEFAULT_MONGO_PORT = 27017;

/** A host name or an address literal: letters, digits, dots, dashes, colons for IPv6. No paths (unix sockets). */
const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?|[0-9A-Fa-f:.]+)$/;
const PEM_RE = /^(?:\s*-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*)+$/;
/** Characters a MongoDB database name may not hold (all platforms), and the NUL. */
const BAD_DB_CHARS = /[/\\. "$*<>:|?\u0000-\u001f\u007f]/;
const SYSTEM_DATABASES = new Set(['admin', 'local', 'config']);

function hasControl(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(s);
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new MongoCredentialsError('The connection string is not valid.');
  }
}

function checkHost(raw: string): string {
  const host = raw.trim().replace(/^\[|\]$/g, '');
  if (!host || host.length > 253 || !HOST_RE.test(host) || host.includes('/')) {
    throw new MongoCredentialsError('The connection string has a host that is not valid.');
  }
  return host.toLowerCase().replace(/\.$/, '');
}

function checkPort(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_MONGO_PORT;
  if (!/^\d{1,5}$/.test(raw)) throw new MongoCredentialsError('The port must be a number from 1 to 65535.');
  const port = Number(raw);
  if (port < 1 || port > 65535) throw new MongoCredentialsError('The port must be a number from 1 to 65535.');
  if (!isAllowedSourcePort(port)) throw new MongoCredentialsError(`Port ${port} is not allowed.`);
  return port;
}

/** A MongoDB database name we copy from: 1-63 bytes, no characters MongoDB refuses, not a system database. */
export function checkDatabaseName(raw: unknown): string {
  const v = typeof raw === 'string' ? raw.trim() : '';
  if (!v) throw new MongoCredentialsError('Enter the database to copy.');
  if (Buffer.byteLength(v, 'utf8') > 63 || BAD_DB_CHARS.test(v)) {
    throw new MongoCredentialsError('The database name is not valid.');
  }
  if (SYSTEM_DATABASES.has(v.toLowerCase())) {
    throw new MongoCredentialsError('Choose an application database, not admin, local or config.');
  }
  return v;
}

function checkAuthSource(raw: string): string {
  if (!raw || Buffer.byteLength(raw, 'utf8') > 63 || hasControl(raw) || /[/\\ "$]/.test(raw)) {
    throw new MongoCredentialsError('The authSource option is not valid.');
  }
  return raw;
}

function checkCa(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const pem = String(raw);
  if (Buffer.byteLength(pem) > MAX_MONGO_CA_CERTIFICATE_BYTES || !PEM_RE.test(pem)) {
    throw new MongoCredentialsError('The CA certificate must be PEM text (-----BEGIN CERTIFICATE----- ...), at most 16 KB.');
  }
  return [pem.trim()];
}

/** Split `host[:port]` or `[v6]:port`. */
function splitHostPort(part: string): { host: string; port?: string } {
  if (part.startsWith('[')) {
    const end = part.indexOf(']');
    if (end < 0) throw new MongoCredentialsError('The connection string is not valid.');
    const rest = part.slice(end + 1);
    if (rest && !rest.startsWith(':')) throw new MongoCredentialsError('The connection string is not valid.');
    return { host: part.slice(0, end + 1), ...(rest ? { port: rest.slice(1) } : {}) };
  }
  const colon = part.lastIndexOf(':');
  // A bare IPv6 address without brackets has several colons: refused, as the URI format asks for brackets.
  if (colon >= 0 && part.indexOf(':') !== colon) throw new MongoCredentialsError('Put an IPv6 address in brackets: [2001:db8::1]:27017.');
  return colon >= 0 ? { host: part.slice(0, colon), port: part.slice(colon + 1) } : { host: part };
}

/** Options that are client tuning only; they are accepted and ignored (we set our own). */
const IGNORED_OPTIONS = new Set([
  'retrywrites',
  'retryreads',
  'w',
  'wtimeoutms',
  'journal',
  'appname',
  'readpreference',
  'readpreferencetags',
  'maxstalenessseconds',
  'readconcernlevel',
  'maxpoolsize',
  'minpoolsize',
  'maxidletimems',
  'maxconnecting',
  'waitqueuetimeoutms',
  'connecttimeoutms',
  'sockettimeoutms',
  'serverselectiontimeoutms',
  'serverselectiontryonce',
  'heartbeatfrequencyms',
  'localthresholdms',
  'timeoutms',
  'zlibcompressionlevel',
  'directconnection',
  'replicaset',
  'srvmaxhosts',
  'uuidrepresentation',
  'servermonitoringmode',
]);

const TLS_CHECKS_OFF = new Set([
  'tlsinsecure',
  'tlsallowinvalidcertificates',
  'tlsallowinvalidhostnames',
  'tlsdisableocspendpointcheck',
  'tlsdisablecertificaterevocationcheck',
]);

const FILE_OPTIONS = new Set(['tlscafile', 'tlscertificatekeyfile', 'tlscertificatekeyfilepassword', 'tlscrlfile']);
const PROXY_OPTIONS = new Set(['proxyhost', 'proxyport', 'proxyusername', 'proxypassword']);

const TLS_REQUIRED = 'This migration always connects over TLS; remove tls=false (or ssl=false) and enable TLS on the server.';
const USE_TRUST_BOX =
  'Certificate checks cannot be turned off in the connection string. Remove the option and tick "Trust this certificate" if the server uses a self-signed certificate.';

function shortName(key: string): string {
  return key.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) || 'unknown';
}

interface ParsedOptions {
  authSource?: string;
  authMechanism?: MongoAuthMechanism;
}

function parseOptions(query: string | undefined): ParsedOptions {
  const out: ParsedOptions = {};
  const seen = new Set<string>();
  for (const pair of (query ?? '').split('&').filter(Boolean)) {
    const eq = pair.indexOf('=');
    const rawKey = decode(eq >= 0 ? pair.slice(0, eq) : pair);
    const key = rawKey.toLowerCase();
    const value = decode(eq >= 0 ? pair.slice(eq + 1) : '');
    if (seen.has(key) && key !== 'readpreferencetags') {
      throw new MongoCredentialsError(`The connection string repeats the option ${shortName(rawKey)}.`);
    }
    seen.add(key);
    const yes = value.trim().toLowerCase() === 'true';
    const no = value.trim().toLowerCase() === 'false';
    if (key === 'tls' || key === 'ssl') {
      if (no) throw new MongoCredentialsError(TLS_REQUIRED);
      if (!yes) throw new MongoCredentialsError(`The ${shortName(rawKey)} option must be true or left out.`);
      continue;
    }
    if (TLS_CHECKS_OFF.has(key)) {
      if (no) continue;
      throw new MongoCredentialsError(USE_TRUST_BOX);
    }
    if (FILE_OPTIONS.has(key)) {
      throw new MongoCredentialsError(
        'Options that read certificate files are not accepted. Paste the server\'s CA certificate in the CA certificate field instead.',
      );
    }
    if (PROXY_OPTIONS.has(key)) throw new MongoCredentialsError('Connections through a proxy are not supported.');
    if (key === 'compressors') {
      const list = value.split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);
      if (list.some((c) => c !== 'none')) {
        throw new MongoCredentialsError('Compression is not used for migrations; remove the compressors option.');
      }
      continue;
    }
    if (key === 'loadbalanced') {
      if (no) continue;
      throw new MongoCredentialsError('Load-balanced connections are not supported. Use the connection string of the cluster itself.');
    }
    if (key === 'authsource') {
      out.authSource = checkAuthSource(value);
      continue;
    }
    if (key === 'authmechanism') {
      const m = value.trim().toUpperCase();
      if (m !== 'SCRAM-SHA-1' && m !== 'SCRAM-SHA-256' && m !== 'DEFAULT') {
        throw new MongoCredentialsError(
          'This migration signs in with a user name and password (SCRAM). Other sign-in methods (X.509, Kerberos, LDAP, AWS, OIDC) are not supported.',
        );
      }
      if (m !== 'DEFAULT') out.authMechanism = m;
      continue;
    }
    if (key === 'authmechanismproperties' || key === 'gssapiservicename') {
      throw new MongoCredentialsError('Sign-in mechanism properties are not supported; sign in with a user name and password.');
    }
    if (IGNORED_OPTIONS.has(key)) continue;
    throw new MongoCredentialsError(`The connection string has an option this migration does not accept: ${shortName(rawKey)}. Remove it and try again.`);
  }
  return out;
}

/**
 * Parse `mongodb://user:password@host1:port,host2/database?options` or `mongodb+srv://user:password@cluster/...`.
 * The password may hold an unencoded "@" (the last one ends the user part), as many people paste them.
 */
export function parseMongoConnectionString(raw: string): Omit<MongoCredentials, 'database' | 'tls'> {
  const s = String(raw ?? '').trim();
  if (!s || s.length > MAX_MONGO_CONNECTION_STRING_LENGTH || hasControl(s)) {
    throw new MongoCredentialsError('The connection string is not valid.');
  }
  const m = /^(mongodb(?:\+srv)?):\/\/([^/?#]*)(?:\/([^?#]*))?(?:\?([^#]*))?(?:#.*)?$/i.exec(s);
  if (!m) throw new MongoCredentialsError('The connection string must start with mongodb:// or mongodb+srv://.');
  const srv = m[1].toLowerCase() === 'mongodb+srv';
  const authority = m[2];
  const at = authority.lastIndexOf('@');
  const userinfo = at >= 0 ? authority.slice(0, at) : '';
  const hostlist = at >= 0 ? authority.slice(at + 1) : authority;
  if (!hostlist) throw new MongoCredentialsError('The connection string has no host.');

  const parts = hostlist.split(',');
  if (parts.length > MAX_MONGO_SEEDS) throw new MongoCredentialsError(`Give at most ${MAX_MONGO_SEEDS} hosts.`);
  const hosts: MongoHost[] = [];
  for (const part of parts) {
    if (!part) throw new MongoCredentialsError('The connection string has an empty host.');
    const { host, port } = splitHostPort(part);
    hosts.push({ host: checkHost(decode(host)), port: srv ? 0 : checkPort(port) });
    if (srv && port !== undefined) throw new MongoCredentialsError('A mongodb+srv:// address has no port.');
  }
  if (srv && hosts.length !== 1) throw new MongoCredentialsError('A mongodb+srv:// address has exactly one host name.');
  if (srv && !/[a-z]/.test(hosts[0].host)) throw new MongoCredentialsError('A mongodb+srv:// address needs a host name, not an address.');

  const colon = userinfo.indexOf(':');
  const username = decode(colon >= 0 ? userinfo.slice(0, colon) : userinfo);
  const password = colon >= 0 ? decode(userinfo.slice(colon + 1)) : '';
  if (username.length > MAX_USER || hasControl(username)) throw new MongoCredentialsError('The user name is not valid.');
  if (password.length > MAX_PASSWORD || password.includes('\u0000')) throw new MongoCredentialsError('The password is too long.');
  if (password && !username) throw new MongoCredentialsError('The connection string has a password but no user name.');

  const options = parseOptions(m[4]);
  const path = m[3] ? decode(m[3]) : '';
  let pathDatabase: string | undefined;
  if (path) {
    try {
      pathDatabase = checkDatabaseName(path);
    } catch (err) {
      // The path names the database to sign in against; admin is allowed there, only not as the source.
      if (path.toLowerCase() === 'admin') pathDatabase = 'admin';
      else throw err;
    }
  }
  return {
    srv,
    hosts,
    username,
    password,
    ...(options.authSource ? { authSource: options.authSource } : {}),
    ...(options.authMechanism ? { authMechanism: options.authMechanism } : {}),
    ...(pathDatabase ? { pathDatabase } : {}),
  };
}

/** How credentials are read: a validate may leave the database out (it then lists the server's databases). */
export interface MongoCredentialsOptions {
  /** No database (empty field, and the string's path empty or `admin`) gives `database: ''` instead of an error. */
  allowNoDatabase?: boolean;
}

/**
 * The credentials a request describes, checked: the string, the database (or the string's path), TLS choices.
 * Without `allowNoDatabase` a database is required (start, the job); with it an empty one is `''`, which only the
 * database listing of a validate reads.
 */
export function mongoCredentialsFromInput(input: MongoConnectionInput, opts: MongoCredentialsOptions = {}): MongoCredentials {
  if (typeof input.connectionString !== 'string' || input.connectionString.trim() === '') {
    throw new MongoCredentialsError('Enter the connection string.');
  }
  const parsed = parseMongoConnectionString(input.connectionString);
  const given = typeof input.database === 'string' ? input.database.trim() : '';
  const named = given || (parsed.pathDatabase !== 'admin' ? parsed.pathDatabase : '') || '';
  const database = !named && opts.allowNoDatabase === true ? '' : checkDatabaseName(named);
  const ca = checkCa(input.caCertificate);
  return {
    ...parsed,
    database,
    tls: {
      ...(ca ? { ca } : {}),
      ...(input.trustCertificate === true ? { trustCertificate: true } : {}),
    },
  };
}

/** Where sign-in happens: the string's authSource, the SRV TXT record's, the path database, else admin. */
export function effectiveAuthSource(c: Pick<MongoCredentials, 'authSource' | 'pathDatabase'>, txtAuthSource?: string): string {
  return c.authSource ?? txtAuthSource ?? c.pathDatabase ?? 'admin';
}

function hostText(h: MongoHost): string {
  const host = h.host.includes(':') ? `[${h.host}]` : h.host;
  return h.port ? `${host}:${h.port}` : host;
}

/** `user@host[,…]/database` (or `user@cluster (SRV)/database`): what logs and the console may show. Never the password. */
export function describeMongoCredentials(c: Pick<MongoCredentials, 'srv' | 'hosts' | 'username' | 'database'>): string {
  const user = c.username ? `${c.username}@` : '';
  const hosts = c.srv ? `${c.hosts[0].host} (SRV)` : `${hostText(c.hosts[0])}${c.hosts.length > 1 ? ` +${c.hosts.length - 1}` : ''}`;
  return `${user}${hosts}/${c.database}`;
}

/** The first host, for display and the per-team "distinct servers" count. */
export function primaryHostKey(c: Pick<MongoCredentials, 'srv' | 'hosts'>): string {
  return c.srv ? `srv:${c.hosts[0].host}` : c.hosts.map(hostText).sort().join(',');
}

/** Sealed form for the job (JSON, then encrypted by the caller). */
export function serializeMongoCredentials(c: MongoCredentials): string {
  return JSON.stringify({
    s: c.srv,
    h: c.hosts,
    u: c.username,
    w: c.password,
    a: c.authSource ?? null,
    m: c.authMechanism ?? null,
    p: c.pathDatabase ?? null,
    d: c.database,
    t: c.tls,
  });
}

export function deserializeMongoCredentials(text: string, opts: MongoCredentialsOptions = {}): MongoCredentials {
  const o = JSON.parse(text);
  const srv = o.s === true;
  const hosts: MongoHost[] = (Array.isArray(o.h) ? o.h : []).slice(0, MAX_MONGO_SEEDS).map((h: any) => ({
    host: checkHost(String(h?.host ?? '')),
    port: srv ? 0 : checkPort(String(h?.port ?? '')),
  }));
  if (!hosts.length) throw new MongoCredentialsError('The connection string has no host.');
  const mech = o.m === 'SCRAM-SHA-1' || o.m === 'SCRAM-SHA-256' ? (o.m as MongoAuthMechanism) : undefined;
  return {
    srv,
    hosts,
    username: String(o.u ?? ''),
    password: String(o.w ?? ''),
    ...(typeof o.a === 'string' ? { authSource: checkAuthSource(o.a) } : {}),
    ...(mech ? { authMechanism: mech } : {}),
    ...(typeof o.p === 'string' ? { pathDatabase: o.p } : {}),
    database: opts.allowNoDatabase === true && (o.d === '' || o.d === null || o.d === undefined) ? '' : checkDatabaseName(o.d),
    tls: {
      ...(Array.isArray(o.t?.ca) ? { ca: o.t.ca.map(String) } : {}),
      ...(o.t?.trustCertificate === true ? { trustCertificate: true } : {}),
    },
  };
}

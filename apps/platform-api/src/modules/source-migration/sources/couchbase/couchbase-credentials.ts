import type { SourceTls } from '../../net/safe-dial';

/**
 * What a user gives to reach a Couchbase source (Couchbase Server 7.0 or newer, or Capella): a `couchbases://`
 * connection string or a host, plus the user name, password and the bucket to copy. The migration talks to the
 * cluster's Query service over HTTPS only (port 18093); it never uses the data service or an SDK, so a string can
 * name hosts and nothing else: its parameters are ignored, `couchbase://` (no TLS) is refused, and a port other
 * than the Query service's TLS port is refused. Names of buckets, scopes and collections are checked against
 * Couchbase's own rules, so no name can change the meaning of a statement.
 */

export interface CouchbaseCredentials {
  /** One or more seed hosts (a connection string may list several); a single name may be a DNS SRV name. */
  hosts: string[];
  /** The Query service's HTTPS port. */
  port: number;
  bucket: string;
  username: string;
  password: string;
  tls: SourceTls;
}

export interface CouchbaseConnectionInput {
  connectionString?: string;
  host?: string;
  port?: number;
  bucket?: string;
  username?: string;
  password?: string;
  trustCertificate?: boolean;
  caCertificate?: string;
}

export class CouchbaseCredentialsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CouchbaseCredentialsError';
  }
}

export const MAX_CONNECTION_STRING_LENGTH = 2048;
export const MAX_CA_CERTIFICATE_BYTES = 16 * 1024;
/** The Query service's TLS port. */
export const COUCHBASE_QUERY_TLS_PORT = 18093;
const MAX_HOSTS = 8;
const MAX_USER = 128;
const MAX_PASSWORD = 1024;

const HOST_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?|\[?[0-9A-Fa-f:.]+\]?)$/;
const PEM_RE = /^(?:\s*-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*)+$/;

/** A bucket name as Couchbase allows it: letters, digits, ".", "_", "-", "%", at most 100 characters. */
export const BUCKET_NAME_RE = /^[A-Za-z0-9._%-]{1,100}$/;
/** A scope or collection name as Couchbase allows it (the system scope and "_"/"%" names other than _default excluded). */
export const KEYSPACE_NAME_RE = /^(?:_default|[A-Za-z0-9-][A-Za-z0-9_%-]{0,250})$/;

export function isBucketName(v: unknown): v is string {
  return typeof v === 'string' && BUCKET_NAME_RE.test(v);
}

export function isKeyspaceName(v: unknown): v is string {
  return typeof v === 'string' && KEYSPACE_NAME_RE.test(v);
}

function hasControl(s: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(s);
}

function checkHost(raw: string): string {
  const host = String(raw ?? '').trim().replace(/^\[|\]$/g, '');
  if (!host || host.length > 253 || !HOST_RE.test(host) || host.startsWith('/')) {
    throw new CouchbaseCredentialsError('Enter the cluster host name or address.');
  }
  return host.toLowerCase().replace(/\.$/, '');
}

function checkPort(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return COUCHBASE_QUERY_TLS_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new CouchbaseCredentialsError('The port must be a number from 1 to 65535.');
  return port;
}

function checkUser(raw: string | undefined): string {
  const v = String(raw ?? '').trim();
  if (!v || v.length > MAX_USER || hasControl(v)) throw new CouchbaseCredentialsError('Enter the user name.');
  return v;
}

function checkPassword(raw: string | undefined): string {
  const v = String(raw ?? '');
  if (v.length > MAX_PASSWORD || v.includes('\u0000')) throw new CouchbaseCredentialsError('The password is too long.');
  return v;
}

/** A start without a bucket: the list is only a choice, a run copies one bucket. */
export const CHOOSE_BUCKET = 'Choose the bucket to migrate: test the connection to list the buckets on the cluster, then pick one.';

/** Options of a read: `allowNoBucket` lets a validate go without a bucket (it then lists the buckets). */
export interface CouchbaseCredentialsOptions {
  allowNoBucket?: boolean;
}

function checkBucket(raw: string | undefined, opts: CouchbaseCredentialsOptions = {}): string {
  const v = String(raw ?? '').trim();
  if (!v && opts.allowNoBucket === true) return '';
  if (!v) throw new CouchbaseCredentialsError(CHOOSE_BUCKET);
  if (!isBucketName(v)) throw new CouchbaseCredentialsError('Enter the name of the bucket to copy (letters, digits, ".", "_", "-" and "%").');
  return v;
}

function checkCa(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
  const pem = String(raw);
  if (Buffer.byteLength(pem) > MAX_CA_CERTIFICATE_BYTES || !PEM_RE.test(pem)) {
    throw new CouchbaseCredentialsError('The CA certificate must be PEM text (-----BEGIN CERTIFICATE----- ...), at most 16 KB.');
  }
  return [pem.trim()];
}

/** The hosts of a `couchbases://` string. Parameters are ignored; a user name or password in it is refused. */
export function parseConnectionString(raw: string): { hosts: string[]; port: number } {
  const text = String(raw ?? '').trim();
  if (!text || text.length > MAX_CONNECTION_STRING_LENGTH || hasControl(text)) {
    throw new CouchbaseCredentialsError('The connection string is not valid.');
  }
  if (/^couchbase:\/\//i.test(text)) {
    throw new CouchbaseCredentialsError('This migration always connects over TLS: use couchbases:// (the TLS form of the connection string).');
  }
  const m = /^couchbases:\/\/([^/?#]*)(?:\/[^?#]*)?(?:\?[^#]*)?$/i.exec(text);
  if (!m) throw new CouchbaseCredentialsError('The connection string must start with couchbases://.');
  const authority = m[1];
  if (authority.includes('@')) {
    throw new CouchbaseCredentialsError('Put the user name and password in their own fields, not in the connection string.');
  }
  const parts = authority.split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) throw new CouchbaseCredentialsError('The connection string has no host.');
  if (parts.length > MAX_HOSTS) throw new CouchbaseCredentialsError(`Give at most ${MAX_HOSTS} hosts.`);
  const hosts: string[] = [];
  let port = COUCHBASE_QUERY_TLS_PORT;
  for (const part of parts) {
    let host = part;
    let portText: string | undefined;
    if (part.startsWith('[')) {
      const end = part.indexOf(']');
      if (end < 0) throw new CouchbaseCredentialsError('The connection string is not valid.');
      host = part.slice(1, end);
      const rest = part.slice(end + 1);
      if (rest) {
        if (!rest.startsWith(':')) throw new CouchbaseCredentialsError('The connection string is not valid.');
        portText = rest.slice(1);
      }
    } else if (part.includes(':')) {
      const i = part.lastIndexOf(':');
      host = part.slice(0, i);
      portText = part.slice(i + 1);
    }
    if (portText !== undefined) {
      // A port in a Couchbase string names the data service; the migration reads through the Query service only.
      if (!/^\d{1,5}$/.test(portText) || Number(portText) !== COUCHBASE_QUERY_TLS_PORT) {
        throw new CouchbaseCredentialsError(
          `The migration reads through the Query service over TLS (port ${COUCHBASE_QUERY_TLS_PORT}); leave the port out of the connection string.`,
        );
      }
      port = COUCHBASE_QUERY_TLS_PORT;
    }
    hosts.push(checkHost(host));
  }
  return { hosts: [...new Set(hosts)], port };
}

/**
 * The credentials a request describes, checked. Connection string and host are exclusive. With `allowNoBucket` an
 * empty bucket reads as '' (a validate that lists the buckets); otherwise a bucket is required.
 */
export function couchbaseCredentialsFromInput(input: CouchbaseConnectionInput, opts: CouchbaseCredentialsOptions = {}): CouchbaseCredentials {
  const hasString = typeof input.connectionString === 'string' && input.connectionString.trim() !== '';
  const hasHost = typeof input.host === 'string' && input.host.trim() !== '';
  if (hasString && hasHost) throw new CouchbaseCredentialsError('Give either a connection string or a host, not both.');
  if (!hasString && !hasHost) throw new CouchbaseCredentialsError('Enter a connection string or the host of the cluster.');
  if (hasString && input.port != null) throw new CouchbaseCredentialsError('Give the port with the host, not with a connection string.');
  const ca = checkCa(input.caCertificate);
  const tls: SourceTls = {
    ...(ca ? { ca } : {}),
    ...(input.trustCertificate === true ? { trustCertificate: true } : {}),
  };
  const where = hasString ? parseConnectionString(input.connectionString!) : { hosts: [checkHost(input.host!)], port: checkPort(input.port) };
  return {
    ...where,
    bucket: checkBucket(input.bucket, opts),
    username: checkUser(input.username),
    password: checkPassword(input.password),
    tls,
  };
}

/** `user@host:port/bucket`: what logs and the console may show. Never the password. */
export function describeCouchbaseCredentials(c: Pick<CouchbaseCredentials, 'username' | 'hosts' | 'port' | 'bucket'>): string {
  const host = c.hosts[0]?.includes(':') ? `[${c.hosts[0]}]` : (c.hosts[0] ?? '');
  return `${c.username}@${host}${c.hosts.length > 1 ? ` (+${c.hosts.length - 1})` : ''}:${c.port}/${c.bucket}`;
}

/** Sealed form for the job and the probe queue (JSON, then encrypted by the caller). */
export function serializeCouchbaseCredentials(c: CouchbaseCredentials): string {
  return JSON.stringify({ h: c.hosts, p: c.port, b: c.bucket, u: c.username, w: c.password, t: c.tls });
}

/** The sealed form read back; `allowNoBucket` only for a validate probe (start checks and the job need a bucket). */
export function deserializeCouchbaseCredentials(text: string, opts: CouchbaseCredentialsOptions = {}): CouchbaseCredentials {
  const o = JSON.parse(text);
  const hosts = Array.isArray(o.h) ? o.h.slice(0, MAX_HOSTS).map((h: unknown) => checkHost(String(h))) : [];
  if (!hosts.length) throw new CouchbaseCredentialsError('Enter the cluster host name or address.');
  return {
    hosts,
    port: checkPort(o.p),
    bucket: checkBucket(o.b, opts),
    username: checkUser(o.u),
    password: checkPassword(o.w),
    tls: {
      ...(Array.isArray(o.t?.ca) ? { ca: o.t.ca.map(String) } : {}),
      ...(o.t?.trustCertificate === true ? { trustCertificate: true } : {}),
    },
  };
}

import { execFile } from 'child_process';
import { createPrivateKey, randomBytes, X509Certificate } from 'crypto';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

/**
 * Certificates for per-project database TLS, made with the `openssl` binary that the API image already carries
 * (Alpine's OpenSSL 3 in production; the arguments below are the ones OpenSSL 3.0 through 4 all accept).
 *
 *  - CA: ECDSA P-256, 10 years, `pathlen:0`, and a critical name constraint: it may only vouch for the
 *    project's own host. A leaked CA key can therefore never impersonate another project, any other name or
 *    any IP address.
 *  - Server certificate: ECDSA P-256, SAN = the host, serverAuth, 1 year (never past the CA's own end).
 *
 * Every run works in a fresh private temporary directory (mode 0700) that is removed whatever happens. Key
 * material is returned to the caller and never logged; an openssl failure message carries no key.
 */

export const CA_DAYS = 3650;
export const SERVER_CERT_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface IssuedCa {
  certPem: string;
  keyPem: string;
  /** SHA-256 of the DER certificate, `AA:BB:…` as `openssl x509 -fingerprint -sha256` prints it. */
  fingerprint: string;
  expiresAt: Date;
}

export interface IssuedServerCert {
  certPem: string;
  keyPem: string;
  issuedAt: Date;
  expiresAt: Date;
}

export interface OpensslOptions {
  /** The binary; tests may point it at another build. */
  openssl?: string;
  timeoutMs?: number;
}

const HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function assertHost(host: string): void {
  // The host is written into an openssl config file: only a plain lower-case DNS name gets that far.
  if (!HOST_RE.test(host)) throw new Error('invalid database host name');
}

function run(bin: string, args: string[], cwd: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, _stdout, stderr) => {
      if (!err) return resolve();
      // stderr of openssl names files and options, never key bytes.
      const detail = String(stderr || err.message).trim().split('\n').slice(0, 3).join(' | ');
      reject(new Error(`openssl ${args[0]} failed: ${detail}`));
    });
  });
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'basefyio-dbtls-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** A positive 128-bit serial as openssl's `-set_serial` takes it. */
function serial(): string {
  const b = randomBytes(16);
  b[0] &= 0x7f;
  b[0] |= 0x01; // never a leading zero byte
  return `0x${b.toString('hex')}`;
}

function genKey(bin: string, dir: string, file: string, timeoutMs: number) {
  return run(bin, ['genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256', '-out', file], dir, timeoutMs);
}

export function caConfig(host: string, projectId: string): string {
  return [
    '[req]',
    'distinguished_name = dn',
    'prompt = no',
    'utf8 = yes',
    '[dn]',
    'O = basefyio',
    `CN = basefyio database CA ${projectId}`,
    '[v3_ca]',
    'basicConstraints = critical, CA:TRUE, pathlen:0',
    'keyUsage = critical, keyCertSign, cRLSign',
    'subjectKeyIdentifier = hash',
    // Only this host (and names below it, which nothing uses). IP addresses are excluded outright, because a
    // DNS-only constraint leaves IP names unconstrained (RFC 5280 4.2.1.10).
    `nameConstraints = critical, permitted;DNS:${host}, excluded;IP:0.0.0.0/0.0.0.0, excluded;IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0`,
    '',
  ].join('\n');
}

export function serverConfig(host: string): string {
  return [
    '[req]',
    'distinguished_name = dn',
    'prompt = no',
    '[dn]',
    `CN = ${host}`,
    '[v3_server]',
    'basicConstraints = critical, CA:FALSE',
    'keyUsage = critical, digitalSignature',
    'extendedKeyUsage = serverAuth',
    `subjectAltName = DNS:${host}`,
    'subjectKeyIdentifier = hash',
    'authorityKeyIdentifier = keyid',
    '',
  ].join('\n');
}

export function caFingerprint(certPem: string): string {
  return new X509Certificate(certPem).fingerprint256;
}

/** A new CA for `host`. */
export async function generateProjectCa(host: string, projectId: string, opts: OpensslOptions = {}): Promise<IssuedCa> {
  assertHost(host);
  if (!/^[A-Za-z0-9-]{1,64}$/.test(projectId)) throw new Error('invalid project id');
  const bin = opts.openssl || 'openssl';
  const timeoutMs = opts.timeoutMs ?? 20_000;
  return withTempDir(async (dir) => {
    await writeFile(join(dir, 'ca.cnf'), caConfig(host, projectId), { mode: 0o600 });
    await genKey(bin, dir, 'ca.key', timeoutMs);
    await run(
      bin,
      ['req', '-new', '-x509', '-config', 'ca.cnf', '-extensions', 'v3_ca', '-key', 'ca.key', '-sha256', '-days', String(CA_DAYS), '-set_serial', serial(), '-out', 'ca.crt'],
      dir,
      timeoutMs,
    );
    const certPem = await readFile(join(dir, 'ca.crt'), 'utf8');
    const keyPem = await readFile(join(dir, 'ca.key'), 'utf8');
    const cert = new X509Certificate(certPem);
    if (!cert.ca) throw new Error('openssl produced a CA certificate without CA:TRUE');
    if (!cert.checkPrivateKey(createPrivateKey(keyPem))) throw new Error('CA key and certificate do not match');
    if (!cert.verify(cert.publicKey)) throw new Error('CA certificate is not self-signed');
    return { certPem, keyPem, fingerprint: cert.fingerprint256, expiresAt: new Date(cert.validTo) };
  });
}

/**
 * A server certificate for `host`, signed by the project's CA. Valid for a year, or until one day before the CA
 * ends if that is sooner; refused when the CA has less than a day left.
 */
export async function issueServerCertificate(
  host: string,
  ca: { certPem: string; keyPem: string },
  opts: OpensslOptions & { now?: Date; days?: number } = {},
): Promise<IssuedServerCert> {
  assertHost(host);
  const bin = opts.openssl || 'openssl';
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const now = opts.now ?? new Date();
  const caCert = new X509Certificate(ca.certPem);
  const caLeftDays = Math.floor((new Date(caCert.validTo).getTime() - now.getTime()) / DAY_MS) - 1;
  const days = Math.min(opts.days ?? SERVER_CERT_DAYS, caLeftDays);
  if (days < 1) throw new Error('the project CA expires too soon to sign a server certificate');
  return withTempDir(async (dir) => {
    await writeFile(join(dir, 'server.cnf'), serverConfig(host), { mode: 0o600 });
    await writeFile(join(dir, 'ca.crt'), ca.certPem, { mode: 0o600 });
    await writeFile(join(dir, 'ca.key'), ca.keyPem, { mode: 0o600 });
    await genKey(bin, dir, 'server.key', timeoutMs);
    await run(bin, ['req', '-new', '-config', 'server.cnf', '-key', 'server.key', '-sha256', '-out', 'server.csr'], dir, timeoutMs);
    await run(
      bin,
      [
        'x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-set_serial', serial(),
        '-sha256', '-days', String(days), '-extfile', 'server.cnf', '-extensions', 'v3_server', '-out', 'server.crt',
      ],
      dir,
      timeoutMs,
    );
    const certPem = await readFile(join(dir, 'server.crt'), 'utf8');
    const keyPem = await readFile(join(dir, 'server.key'), 'utf8');
    const cert = new X509Certificate(certPem);
    if (!cert.verify(caCert.publicKey)) throw new Error('server certificate is not signed by the project CA');
    if (cert.checkHost(host) !== host) throw new Error('server certificate does not name the host');
    if (!cert.checkPrivateKey(createPrivateKey(keyPem))) throw new Error('server key and certificate do not match');
    return { certPem, keyPem, issuedAt: new Date(cert.validFrom), expiresAt: new Date(cert.validTo) };
  });
}

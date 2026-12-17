import { execFileSync } from 'child_process';
import { X509Certificate } from 'crypto';
import { mkdtempSync, readdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { CA_DAYS, caConfig, generateProjectCa, issueServerCertificate, serverConfig } from './db-cert-openssl';

const DAY = 24 * 60 * 60 * 1000;
const ID = 'b3c1d2e4-0000-4000-8000-000000000001';
const HOST = `${ID}.db.example.test`;

let haveOpenssl = true;
try {
  execFileSync('openssl', ['version'], { stdio: 'ignore' });
} catch {
  haveOpenssl = false;
}

describe('openssl configs', () => {
  it('constrains the CA to the host and excludes every IP address', () => {
    const c = caConfig(HOST, ID);
    expect(c).toContain(`nameConstraints = critical, permitted;DNS:${HOST}, excluded;IP:0.0.0.0/0.0.0.0`);
    expect(c).toContain('basicConstraints = critical, CA:TRUE, pathlen:0');
    expect(serverConfig(HOST)).toContain(`subjectAltName = DNS:${HOST}`);
    expect(serverConfig(HOST)).toContain('extendedKeyUsage = serverAuth');
  });

  it('refuses a host that could inject into the config file', async () => {
    await expect(generateProjectCa('x.example.test\nnameConstraints = x', ID)).rejects.toThrow('invalid database host name');
    await expect(generateProjectCa('X.example.test', ID)).rejects.toThrow('invalid database host name');
    await expect(generateProjectCa(HOST, 'a b')).rejects.toThrow('invalid project id');
  });
});

(haveOpenssl ? describe : describe.skip)('certificates made with openssl', () => {
  // A private TMPDIR so the test can see that every run cleans up after itself.
  const oldTmp = process.env.TMPDIR;
  const scratch = mkdtempSync(join(tmpdir(), 'dbtls-spec-'));
  beforeAll(() => (process.env.TMPDIR = scratch));
  afterAll(() => (process.env.TMPDIR = oldTmp));

  let ca: Awaited<ReturnType<typeof generateProjectCa>>;
  beforeAll(async () => {
    ca = await generateProjectCa(HOST, ID);
  });

  it('makes an ECDSA P-256 CA for ten years with the name constraint', () => {
    const cert = new X509Certificate(ca.certPem);
    expect(cert.ca).toBe(true);
    expect(cert.publicKey.asymmetricKeyType).toBe('ec');
    expect(cert.publicKey.asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
    const days = (new Date(cert.validTo).getTime() - new Date(cert.validFrom).getTime()) / DAY;
    expect(Math.round(days)).toBe(CA_DAYS);
    expect(ca.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    const text = execFileSync('openssl', ['x509', '-noout', '-text'], { input: ca.certPem }).toString();
    expect(text).toMatch(/Name Constraints: critical/);
    expect(text).toContain(`DNS:${HOST}`);
    expect(ca.keyPem).toContain('PRIVATE KEY');
  });

  it('issues a one-year server certificate for the host that verifies against the CA', async () => {
    const leaf = await issueServerCertificate(HOST, ca);
    const cert = new X509Certificate(leaf.certPem);
    expect(cert.checkHost(HOST)).toBe(HOST);
    expect(cert.checkHost(`other.db.example.test`)).toBeUndefined();
    expect(cert.verify(new X509Certificate(ca.certPem).publicKey)).toBe(true);
    expect(cert.ca).toBe(false);
    expect(cert.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1']);
    expect(Math.round((leaf.expiresAt.getTime() - leaf.issuedAt.getTime()) / DAY)).toBe(365);
    const dir = mkdtempSync(join(scratch, 'v-'));
    writeFileSync(join(dir, 'ca.crt'), ca.certPem);
    writeFileSync(join(dir, 'leaf.crt'), leaf.certPem);
    execFileSync('openssl', ['verify', '-CAfile', join(dir, 'ca.crt'), '-verify_hostname', HOST, join(dir, 'leaf.crt')]);
  });

  it('a certificate the CA signs for any other name fails verification (the name constraint holds)', () => {
    const dir = mkdtempSync(join(scratch, 'nc-'));
    writeFileSync(join(dir, 'ca.crt'), ca.certPem);
    writeFileSync(join(dir, 'ca.key'), ca.keyPem);
    const other = 'other-project.db.example.test';
    writeFileSync(join(dir, 'x.cnf'), serverConfig(other));
    const run = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
    run(['genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256', '-out', 'x.key']);
    run(['req', '-new', '-config', 'x.cnf', '-key', 'x.key', '-out', 'x.csr']);
    run(['x509', '-req', '-in', 'x.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-set_serial', '7', '-days', '30', '-extfile', 'x.cnf', '-extensions', 'v3_server', '-out', 'x.crt']);
    expect(() => run(['verify', '-CAfile', 'ca.crt', 'x.crt'])).toThrow(/permitted subtree violation|name constraint/i);
  });

  it('never issues past the end of the CA', async () => {
    const leaf = await issueServerCertificate(HOST, ca, { now: new Date(Date.now() + (CA_DAYS - 100) * DAY) });
    expect(leaf.expiresAt.getTime()).toBeLessThanOrEqual(new Date(new X509Certificate(ca.certPem).validTo).getTime() - DAY + 60_000);
    await expect(issueServerCertificate(HOST, ca, { now: new Date(Date.now() + CA_DAYS * DAY) })).rejects.toThrow('expires too soon');
  });

  it('refuses a CA key that does not belong to the CA', async () => {
    const other = await generateProjectCa(HOST, ID);
    await expect(issueServerCertificate(HOST, { certPem: ca.certPem, keyPem: other.keyPem })).rejects.toThrow(/do not match|not signed by the project CA/);
  });

  it('cleans up its temporary directories, also when openssl fails', async () => {
    await expect(generateProjectCa(HOST, ID, { openssl: '/nonexistent/openssl' })).rejects.toThrow();
    expect(readdirSync(scratch).filter((n) => n.startsWith('basefyio-dbtls-'))).toEqual([]);
  });
});

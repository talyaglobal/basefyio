import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { buildGateTls, GateTlsState, normaliseServerName, parseGateTls } from './gate-tls';

const SUFFIX = 'db.example.test';
const P1 = '11111111-1111-4111-8111-111111111111';

let pair: { cert: string; key: string } | null = null;
try {
  const dir = mkdtempSync(join(tmpdir(), 'gate-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-subj', `/CN=${P1}.${SUFFIX}`, '-days', '1', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
  pair = { cert: readFileSync(join(dir, 'c.pem'), 'utf8'), key: readFileSync(join(dir, 'k.pem'), 'utf8') };
} catch {
  pair = null;
}
const CERT = pair?.cert ?? '-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n';
const KEY = pair?.key ?? '-----BEGIN ' + 'PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----\n';

const project = (over: any = {}) => ({
  id: P1,
  dbName: 'kb_orders',
  dbUser: 'kb_user_orders',
  dbReadonlyUser: 'kb_user_orders_readonly',
  extraRoles: [{ roleName: 'kb_xr_worker' }],
  dbCertificate: { host: `${P1}.${SUFFIX}`, leafCertPem: CERT, leafKeyEnc: 'enc:v1:leaf' },
  ...over,
});

describe('gate-tls.json', () => {
  it('lists each certified project by host with its database, login roles and server certificate only', () => {
    const file = buildGateTls([project(), project({ id: 'p2', dbCertificate: null })], { suffix: SUFFIX, decryptKey: () => KEY });
    expect(Object.keys(file.hosts)).toEqual([`${P1}.${SUFFIX}`]);
    expect(file.hosts[`${P1}.${SUFFIX}`]).toEqual({
      projectId: P1,
      database: 'kb_orders',
      roles: ['kb_user_orders', 'kb_user_orders_readonly', 'kb_xr_worker'],
      cert: CERT,
      key: KEY,
    });
  });

  it('leaves out a certificate for another host and a key that cannot be decrypted', () => {
    const errors: string[] = [];
    const file = buildGateTls(
      [project({ dbCertificate: { host: `${P1}.old.example.test`, leafCertPem: CERT, leafKeyEnc: 'x' } }), project({ id: '22222222-2222-4222-8222-222222222222', dbCertificate: { host: `22222222-2222-4222-8222-222222222222.${SUFFIX}`, leafCertPem: CERT, leafKeyEnc: 'bad' } })],
      { suffix: SUFFIX, decryptKey: () => { throw new Error('bad key'); }, onError: (id) => errors.push(id) },
    );
    expect(file.hosts).toEqual({});
    expect(errors).toEqual(['22222222-2222-4222-8222-222222222222']);
  });

  it('round-trips and refuses a damaged file', () => {
    const file = buildGateTls([project()], { suffix: SUFFIX, decryptKey: () => KEY });
    expect(parseGateTls(JSON.stringify(file))).toEqual(file);
    expect(parseGateTls('{')).toBeNull();
    expect(parseGateTls(JSON.stringify({ version: 2, hosts: {} }))).toBeNull();
    const h = `${P1}.${SUFFIX}`;
    for (const broken of [{ ...file.hosts[h], key: 'nope' }, { ...file.hosts[h], roles: ['a\nb'] }, { ...file.hosts[h], database: '' }]) {
      expect(parseGateTls(JSON.stringify({ version: 1, hosts: { [h]: broken } }))).toBeNull();
    }
    expect(parseGateTls(JSON.stringify({ version: 1, hosts: { 'UPPER.example.test': file.hosts[h] } }))).toBeNull();
  });

  it('compares server names without case or a trailing dot', () => {
    expect(normaliseServerName(`${P1.toUpperCase()}.DB.example.test.`)).toBe(`${P1}.${SUFFIX}`);
    expect(normaliseServerName('')).toBeNull();
    expect(normaliseServerName(undefined)).toBeNull();
  });

  (pair ? it : it.skip)('loads a TLS context per host and refuses a file whose key does not load', () => {
    const file = buildGateTls([project()], { suffix: SUFFIX, decryptKey: () => KEY });
    const state = new GateTlsState(file);
    expect(state.size).toBe(1);
    expect(state.lookup(`${P1.toUpperCase()}.${SUFFIX}`)).toMatchObject({ projectId: P1, database: 'kb_orders' });
    expect(state.lookup('db.example.test')).toBeNull();
    expect(state.lookup(undefined)).toBeNull();
    const h = `${P1}.${SUFFIX}`;
    expect(() => new GateTlsState({ version: 1, hosts: { [h]: { ...file.hosts[h], key: '-----BEGIN ' + 'PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n' } } })).toThrow();
  });
});

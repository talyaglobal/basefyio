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

  it('carries the team for the per-team caps; a file without one (older API) still loads, each project its own team', () => {
    const file = buildGateTls([project({ teamId: 'team-1' })], { suffix: SUFFIX, decryptKey: () => KEY });
    const h = `${P1}.${SUFFIX}`;
    expect(file.hosts[h].teamId).toBe('team-1');
    expect(parseGateTls(JSON.stringify(file))!.hosts[h].teamId).toBe('team-1');
    const old = JSON.parse(JSON.stringify(file));
    delete old.hosts[h].teamId;
    const parsed = parseGateTls(JSON.stringify(old))!;
    expect(parsed.hosts[h]).toBeDefined();
    expect(parsed.hosts[h].teamId).toBeUndefined();
    if (pair) {
      expect(new GateTlsState(file).lookup(h)!.team).toBe('team:team-1');
      expect(new GateTlsState(parsed).lookup(h)!.team).toBe(`project:${P1}`);
    }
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

  it('never lists platform roles or databases, nor a project on a dedicated database', () => {
    const file = buildGateTls(
      [
        project({ dbReadonlyUser: 'postgres', extraRoles: [{ roleName: 'streaming_replica' }, { roleName: 'cnpg_pooler_pgbouncer' }, { roleName: 'kb_xr_ok' }] }),
        project({ id: '33333333-3333-4333-8333-333333333333', dbName: 'keycloak', dbCertificate: { host: `33333333-3333-4333-8333-333333333333.${SUFFIX}`, leafCertPem: CERT, leafKeyEnc: 'x' } }),
        project({ id: '44444444-4444-4444-8444-444444444444', infrastructure: { id: 'i' }, dbCertificate: { host: `44444444-4444-4444-8444-444444444444.${SUFFIX}`, leafCertPem: CERT, leafKeyEnc: 'x' } }),
      ],
      { suffix: SUFFIX, decryptKey: () => KEY },
    );
    expect(Object.keys(file.hosts)).toEqual([`${P1}.${SUFFIX}`]);
    expect(file.hosts[`${P1}.${SUFFIX}`].roles).toEqual(['kb_user_orders', 'kb_xr_ok']);
  });

  it('round-trips; a damaged file is refused, a damaged host entry is skipped and the others load', () => {
    const file = buildGateTls([project()], { suffix: SUFFIX, decryptKey: () => KEY });
    expect(parseGateTls(JSON.stringify(file))).toEqual(file);
    expect(parseGateTls('{')).toBeNull();
    expect(parseGateTls(JSON.stringify({ version: 2, hosts: {} }))).toBeNull();
    const h = `${P1}.${SUFFIX}`;
    const good = file.hosts[h];
    for (const broken of [{ ...good, key: 'nope' }, { ...good, roles: ['a\nb'] }, { ...good, database: '' }]) {
      const skipped: string[] = [];
      const parsed = parseGateTls(JSON.stringify({ version: 1, hosts: { 'bad.example.test': broken, [h]: good } }), (host) => skipped.push(host));
      expect(parsed?.hosts).toEqual({ [h]: good });
      expect(skipped).toEqual(['bad.example.test']);
    }
    expect(parseGateTls(JSON.stringify({ version: 1, hosts: { 'UPPER.example.test': good } }))?.hosts).toEqual({});
  });

  it('compares server names without case or a trailing dot', () => {
    expect(normaliseServerName(`${P1.toUpperCase()}.DB.example.test.`)).toBe(`${P1}.${SUFFIX}`);
    expect(normaliseServerName('')).toBeNull();
    expect(normaliseServerName(undefined)).toBeNull();
  });

  (pair ? it : it.skip)('loads a TLS context per host; a key that does not load skips that host only', () => {
    const file = buildGateTls([project()], { suffix: SUFFIX, decryptKey: () => KEY });
    const state = new GateTlsState(file);
    expect(state.size).toBe(1);
    expect(state.lookup(`${P1.toUpperCase()}.${SUFFIX}`)).toMatchObject({ projectId: P1, database: 'kb_orders' });
    expect(state.lookup('db.example.test')).toBeNull();
    expect(state.lookup(undefined)).toBeNull();
    const h = `${P1}.${SUFFIX}`;
    const skipped: string[] = [];
    const mixed = new GateTlsState(
      { version: 1, hosts: { 'bad.example.test': { ...file.hosts[h], key: '-----BEGIN ' + 'PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n' }, [h]: file.hosts[h] } },
      { onSkip: (host) => skipped.push(host) },
    );
    expect(skipped).toEqual(['bad.example.test']);
    expect(mixed.size).toBe(1);
    expect(mixed.lookup(h)).not.toBeNull();
  });

  (pair ? it : it.skip)('reuses the TLS context of a host whose certificate did not change', () => {
    const file = buildGateTls([project()], { suffix: SUFFIX, decryptKey: () => KEY });
    const h = `${P1}.${SUFFIX}`;
    const first = new GateTlsState(file);
    expect(first.built).toBe(1);
    const again = new GateTlsState(JSON.parse(JSON.stringify(file)), { previous: first });
    expect(again.built).toBe(0);
    expect(again.lookup(h)!.context).toBe(first.lookup(h)!.context);
    // A changed role list still takes effect without a new context.
    const fewer = new GateTlsState({ version: 1, hosts: { [h]: { ...file.hosts[h], roles: ['kb_user_orders', 'postgres'] } } }, { previous: again });
    expect([...fewer.lookup(h)!.roles]).toEqual(['kb_user_orders']);
  });
});

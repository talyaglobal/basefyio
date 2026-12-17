import { buildConnectionDetails, PASSWORD_PLACEHOLDER, stripProjectSecrets } from './project-secrets';

const P1 = '11111111-1111-4111-8111-111111111111';
const HOST = `${P1}.db.example.test`;

const row = (over: any = {}) => ({
  id: P1,
  dbHost: 'postgres',
  dbPort: 5432,
  dbName: 'kb_orders',
  dbUser: 'kb_user_orders',
  dbPassword: 'owner-secret',
  keycloakRealm: 'r',
  anonKey: 'anon',
  serviceKey: 'svc',
  dbReadonlyUser: 'kb_user_orders_readonly',
  dbReadonlyPassword: 'ro-secret',
  extraRoles: [{ id: 'x1', label: 'w', roleName: 'kb_xr_w', password: 'xr-secret', memberOf: 'none', createdAt: new Date(0) }],
  dbCertificate: { host: HOST },
  infrastructure: null,
  ...over,
});
const config = (extra: Record<string, unknown> = {}) =>
  ({ get: (k: string) => ({ 'pgbouncer.externalHost': 'db.example.test', 'pgbouncer.externalPort': 6432, ...extra } as any)[k] }) as any;
const ON = { 'dbTls.hostSuffix': 'db.example.test' };

describe('connection details: the project database host', () => {
  it('changes nothing while DB_TLS_HOST_SUFFIX is unset', () => {
    const out = buildConnectionDetails(row(), config());
    expect(out.databaseTls).toMatchObject({ enabled: false, host: null, certificateReady: false, direct: { available: false }, verifiedPooler: { available: false } });
    expect(out.directUri).toBeNull();
    expect(out.verifiedPoolerUri).toBeNull();
    expect(out.readonly?.directUri).toBeNull();
  });

  it('keeps uri and poolerUri exactly as before when it is on', () => {
    const before = buildConnectionDetails(row(), config());
    const after = buildConnectionDetails(row(), config({ ...ON, 'dbTls.directLive': true, 'dbTls.poolerSniLive': true }), { reveal: true });
    const beforeRevealed = buildConnectionDetails(row(), config(), { reveal: true });
    expect(after.uri).toBe(beforeRevealed.uri);
    expect(after.poolerUri).toBe(beforeRevealed.poolerUri);
    expect(buildConnectionDetails(row(), config(ON)).poolerUri).toBe(before.poolerUri);
  });

  it('does not advertise direct or the verified pooler until their settings say they are live', () => {
    const out = buildConnectionDetails(row(), config(ON));
    expect(out.databaseTls).toMatchObject({ enabled: true, host: HOST, certificateReady: true, rootCertFile: 'basefyio-ca.crt' });
    expect(out.directUri).toBeNull();
    expect(out.verifiedPoolerUri).toBeNull();
  });

  it('offers verify-full URIs on the project host once live, masked unless revealed', () => {
    const cfg = config({ ...ON, 'dbTls.directLive': true, 'dbTls.directPort': 5432, 'dbTls.poolerSniLive': true });
    const masked = buildConnectionDetails(row(), cfg);
    expect(masked.directUri).toBe(`postgresql://kb_user_orders:${PASSWORD_PLACEHOLDER}@${HOST}:5432/kb_orders?sslmode=verify-full&sslrootcert=basefyio-ca.crt`);
    expect(masked.verifiedPoolerUri).toBe(`postgresql://kb_user_orders:${PASSWORD_PLACEHOLDER}@${HOST}:6432/kb_orders?sslmode=verify-full&sslrootcert=basefyio-ca.crt`);
    expect(JSON.stringify(masked)).not.toMatch(/owner-secret|ro-secret|xr-secret/);
    const shown = buildConnectionDetails(row(), cfg, { reveal: true });
    expect(shown.directUri).toBe(`postgresql://kb_user_orders:owner-secret@${HOST}:5432/kb_orders?sslmode=verify-full&sslrootcert=basefyio-ca.crt`);
    expect(shown.readonly?.directUri).toContain('kb_user_orders_readonly:ro-secret@');
    expect(shown.extraRoles[0].verifiedPoolerUri).toContain('kb_xr_w:xr-secret@');
  });

  it('offers nothing on the project host before its certificate exists, or for another host', () => {
    const cfg = config({ ...ON, 'dbTls.directLive': true });
    expect(buildConnectionDetails(row({ dbCertificate: null }), cfg).directUri).toBeNull();
    expect(buildConnectionDetails(row({ dbCertificate: { host: `${P1}.old.example.test` } }), cfg).directUri).toBeNull();
    expect(buildConnectionDetails(row({ id: undefined }), cfg).databaseTls.host).toBeNull();
  });

  it('offers no verified or direct URI for a project on a dedicated database (or when that is unknown)', () => {
    const cfg = config({ ...ON, 'dbTls.directLive': true, 'dbTls.poolerSniLive': true });
    for (const infrastructure of [{ id: 'i1' }, undefined]) {
      const out = buildConnectionDetails(row({ infrastructure }), cfg, { reveal: true });
      expect(out.directUri).toBeNull();
      expect(out.verifiedPoolerUri).toBeNull();
      expect(out.databaseTls).toMatchObject({ direct: { available: false }, verifiedPooler: { available: false } });
    }
  });

  it('a general project read drops the certificate relation', () => {
    expect(stripProjectSecrets({ id: 'p', dbCertificate: { caKeyEnc: 'x' } } as any)).not.toHaveProperty('dbCertificate');
  });
});

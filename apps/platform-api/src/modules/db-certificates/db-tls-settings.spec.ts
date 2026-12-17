import { normaliseHostSuffix, projectDbHost, readDbTlsSettings } from './db-tls-settings';

const cfg = (v: Record<string, unknown>) => ({ get: (k: string) => v[k] }) as any;

describe('database TLS settings', () => {
  it('is off without a suffix, which is the default', () => {
    expect(readDbTlsSettings(cfg({}))).toBeNull();
    expect(readDbTlsSettings(cfg({ 'dbTls.hostSuffix': '' }))).toBeNull();
  });

  it('is off for a suffix that is not a DNS name', () => {
    for (const bad of ['localhost', 'db..example.com', '*.db.example.com', 'db example.com', 'db.example.com/x', '-db.example.com']) {
      expect(normaliseHostSuffix(bad)).toBeNull();
    }
  });

  it('normalises case and dots', () => {
    expect(normaliseHostSuffix(' .DB.Basefyio.com. ')).toBe('db.basefyio.com');
  });

  it('reads the live switches and ports', () => {
    expect(
      readDbTlsSettings(cfg({ 'dbTls.hostSuffix': 'db.basefyio.com', 'dbTls.directLive': true, 'dbTls.directPort': 5432, 'pgbouncer.externalPort': 6432 })),
    ).toMatchObject({ suffix: 'db.basefyio.com', directLive: true, directPort: 5432, poolerSniLive: false, poolerPort: 6432 });
  });

  it('builds the host from the project id, never anything that is not one label', () => {
    expect(projectDbHost('3F2A9C10-AAAA-4BBB-8CCC-000000000001', 'db.basefyio.com')).toBe('3f2a9c10-aaaa-4bbb-8ccc-000000000001.db.basefyio.com');
    for (const bad of ['', 'a.b', 'x'.repeat(64), 'a_b', '-a', 'a-', '../x']) expect(projectDbHost(bad, 'db.basefyio.com')).toBeNull();
  });
});

import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  isPlatformPgHost,
  platformPgChildEnv,
  platformPgConnectionString,
  platformPgSsl,
  platformPgTlsSettings,
} from './pg-ssl';

const caFile = join(mkdtempSync(join(tmpdir(), 'pg-ssl-')), 'ca.crt');
writeFileSync(caFile, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');

const env = (over: Record<string, string>): NodeJS.ProcessEnv => ({ POSTGRES_HOST: 'postgres', ...over });

describe('platformPgSsl', () => {
  it('is off by default: nothing changes for any host', () => {
    const e = env({});
    expect(platformPgTlsSettings(e).mode).toBe('off');
    expect(platformPgSsl('postgres', e)).toBeUndefined();
    expect(platformPgChildEnv('postgres', e)).toEqual({});
    const url = 'postgresql://u:p@postgres:5432/db?sslmode=disable';
    expect(platformPgConnectionString(url, e)).toEqual({ connectionString: url, ssl: undefined });
  });

  it('treats "off" and blank the same', () => {
    expect(platformPgSsl('postgres', env({ POSTGRES_TLS_MODE: 'off' }))).toBeUndefined();
    expect(platformPgSsl('postgres', env({ POSTGRES_TLS_MODE: '  ' }))).toBeUndefined();
  });

  it('require: encrypts to owned hosts without checking the certificate', () => {
    const e = env({ POSTGRES_TLS_MODE: 'require', POSTGRES_TLS_HOSTS: 'pg-dedicated-1, PG-RW.basefyio-data.svc.' });
    expect(platformPgSsl('postgres', e)).toEqual({ rejectUnauthorized: false });
    expect(platformPgSsl('POSTGRES', e)).toEqual({ rejectUnauthorized: false });
    expect(platformPgSsl('pg-dedicated-1', e)).toEqual({ rejectUnauthorized: false });
    expect(platformPgSsl('pg-rw.basefyio-data.svc', e)).toEqual({ rejectUnauthorized: false });
    expect(platformPgChildEnv('postgres', e)).toEqual({ PGSSLMODE: 'require' });
  });

  it('an entry starting with a dot owns every host under that domain (dedicated compute clusters)', () => {
    const e = env({ POSTGRES_TLS_MODE: 'require', POSTGRES_TLS_HOSTS: '.basefyio-compute.svc' });
    expect(platformPgSsl('p-0123456789ab-rw.basefyio-compute.svc', e)).toEqual({ rejectUnauthorized: false });
    expect(platformPgSsl('P-0123456789AB-RW.basefyio-compute.svc.', e)).toEqual({ rejectUnauthorized: false });
    expect(platformPgSsl('basefyio-compute.svc', e)).toBeUndefined();
    expect(platformPgSsl('evil-basefyio-compute.svc', e)).toBeUndefined();
    expect(platformPgSsl('bf-pg-acme', e)).toBeUndefined();
    // Without the entry nothing changes for those hosts.
    expect(platformPgSsl('p-0123456789ab-rw.basefyio-compute.svc', env({ POSTGRES_TLS_MODE: 'require' }))).toBeUndefined();
  });

  it('leaves hosts the platform does not own exactly as before', () => {
    const e = env({ POSTGRES_TLS_MODE: 'require' });
    expect(isPlatformPgHost('db.abcdefgh.supabase.co', e)).toBe(false);
    expect(platformPgSsl('db.abcdefgh.supabase.co', e)).toBeUndefined();
    expect(platformPgSsl('bf-pg-acme', e)).toBeUndefined();
    expect(platformPgSsl(undefined, e)).toBeUndefined();
    expect(platformPgSsl('', e)).toBeUndefined();
    expect(platformPgChildEnv('recovery-host', e)).toEqual({});
    const foreign = 'postgresql://u:p@db.x.supabase.co:5432/postgres?sslmode=require';
    expect(platformPgConnectionString(foreign, e)).toEqual({ connectionString: foreign, ssl: undefined });
  });

  it('owned connection strings lose their own sslmode and take the helper ssl', () => {
    const e = env({ POSTGRES_TLS_MODE: 'require' });
    const r = platformPgConnectionString('postgresql://u:p%40x@postgres:5432/db?sslmode=disable&application_name=a', e);
    expect(r.ssl).toEqual({ rejectUnauthorized: false });
    expect(r.connectionString).toBe('postgresql://u:p%40x@postgres:5432/db?application_name=a');
  });

  it('verify-ca: CA bundle, chain checked, name not checked', () => {
    const e = env({ POSTGRES_TLS_MODE: 'verify-ca', POSTGRES_TLS_CA_FILE: caFile });
    const ssl = platformPgSsl('postgres', e)!;
    expect(ssl.rejectUnauthorized).toBe(true);
    expect(Buffer.isBuffer(ssl.ca)).toBe(true);
    expect(ssl.checkServerIdentity!('other', {} as any)).toBeUndefined();
    expect(platformPgChildEnv('postgres', e)).toEqual({ PGSSLMODE: 'verify-ca', PGSSLROOTCERT: caFile });
  });

  it('verify-full: CA bundle and the default host name check', () => {
    const e = env({ POSTGRES_TLS_MODE: 'verify-full', POSTGRES_TLS_CA_FILE: caFile });
    const ssl = platformPgSsl('postgres', e)!;
    expect(ssl.rejectUnauthorized).toBe(true);
    expect(ssl.checkServerIdentity).toBeUndefined();
    expect(platformPgChildEnv('postgres', e)).toEqual({ PGSSLMODE: 'verify-full', PGSSLROOTCERT: caFile });
  });

  it('refuses a configuration it cannot honour instead of falling back to plaintext', () => {
    expect(() => platformPgTlsSettings(env({ POSTGRES_TLS_MODE: 'prefer' }))).toThrow(/POSTGRES_TLS_MODE/);
    expect(() => platformPgTlsSettings(env({ POSTGRES_TLS_MODE: 'verify-full' }))).toThrow(/POSTGRES_TLS_CA_FILE/);
    expect(() =>
      platformPgTlsSettings(env({ POSTGRES_TLS_MODE: 'verify-ca', POSTGRES_TLS_CA_FILE: '/nonexistent/ca.crt' })),
    ).toThrow(/cannot be read/);
  });
});

import { describe, expect, it } from 'vitest';
import { dbTlsClients, parsePostgresUri, prismaUri } from '@/lib/db-tls-examples';

const URI = 'postgresql://app:[YOUR-PASSWORD]@p1.db.basefyio.com:5432/appdb?sslmode=verify-full&sslrootcert=basefyio-ca.crt';

describe('database TLS client examples', () => {
  it('reads the parts of a masked string', () => {
    expect(parsePostgresUri(URI)).toEqual({ user: 'app', password: '[YOUR-PASSWORD]', host: 'p1.db.basefyio.com', port: '5432', database: 'appdb' });
    expect(parsePostgresUri('not a uri')).toBeNull();
  });

  it('gives Prisma the form that really verifies, never verify-full', () => {
    expect(prismaUri(URI, 'basefyio-ca.crt')).toBe(
      'postgresql://app:[YOUR-PASSWORD]@p1.db.basefyio.com:5432/appdb?sslmode=require&sslcert=basefyio-ca.crt&sslaccept=strict',
    );
    const prisma = dbTlsClients({ uri: URI, mode: 'direct', rootCertFile: 'basefyio-ca.crt' }).find((c) => c.id === 'prisma')!;
    expect(prisma.code).toContain('sslmode=require&sslcert=basefyio-ca.crt&sslaccept=strict');
    expect(prisma.code).not.toContain('verify-full');
  });

  it('passes the CA content to postgres.js and the file to the libpq family', () => {
    const list = dbTlsClients({ uri: URI, mode: 'pooler', rootCertFile: 'basefyio-ca.crt' });
    expect(list.find((c) => c.id === 'postgres-js')!.code).toContain("ssl: { ca: readFileSync('basefyio-ca.crt', 'utf8') }");
    expect(list.find((c) => c.id === 'psql')!.code).toContain('sslmode=verify-full&sslrootcert=basefyio-ca.crt');
  });

  it('marks only JDBC as untested and never suggests channel_binding=require', () => {
    const list = dbTlsClients({ uri: URI, mode: 'direct', rootCertFile: 'basefyio-ca.crt' });
    expect(list.filter((c) => c.untested).map((c) => c.id)).toEqual(['jdbc']);
    for (const c of list) expect(c.code).not.toMatch(/channel_binding=require/);
  });

  it('never carries a credential', () => {
    for (const c of dbTlsClients({ uri: URI, mode: 'pooler', rootCertFile: 'basefyio-ca.crt' })) {
      expect(c.code).not.toMatch(/postgres(ql)?:\/\/[^:]+:(?!\[YOUR-PASSWORD\])[^@]+@/);
    }
  });
});

import {
  credentialsFromInput,
  describeCredentials,
  deserializeCredentials,
  parseConnectionString,
  serializeCredentials,
} from './postgres-credentials';

const PEM = '-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUQ0FfYWJj\n-----END CERTIFICATE-----';

describe('parseConnectionString', () => {
  it('reads user, password, host, port and database', () => {
    expect(parseConnectionString('postgresql://app:s3cret@db.example.com:6543/shop?sslmode=require')).toEqual({
      host: 'db.example.com',
      port: 6543,
      user: 'app',
      password: 's3cret',
      database: 'shop',
    });
  });

  it('decodes a URL-encoded password and defaults the port and database like libpq', () => {
    expect(parseConnectionString('postgres://neo:p%40ss%2Fw%3Ard@ep-cool.eu-central-1.aws.neon.tech')).toEqual({
      host: 'ep-cool.eu-central-1.aws.neon.tech',
      port: 5432,
      user: 'neo',
      password: 'p@ss/w:rd',
      database: 'neo',
    });
  });

  it('reads an IPv6 literal in brackets', () => {
    expect(parseConnectionString('postgresql://u:p@[2001:db8::10]:5433/db')).toMatchObject({ host: '2001:db8::10', port: 5433 });
  });

  it.each([
    ['postgresql://u:p@h1:5432,h2:5432/db', /one host/],
    ['postgresql://u:p@/db?host=/var/run/postgresql', /no host/],
    ['postgresql://u:p@db.example.com/db?host=10.0.0.1', /address part/],
    ['postgresql://u:p@db.example.com/db?hostaddr=10.0.0.1', /address part/],
    ['postgresql://u:p@db.example.com/db?sslmode=disable', /always connects over TLS/],
    ['mysql://u:p@db.example.com/db', /must start with postgresql/],
    ['postgresql://u:p@db.example.com:99999/db', /port/],
    ['postgresql://u:p@db.exa mple.com/db', /host/],
    ['postgresql://:p@db.example.com/db', /user name/],
    ['postgresql://u:%E0%A4%A@db.example.com/db', /not valid/],
  ])('refuses %s', (raw, message) => {
    expect(() => parseConnectionString(raw)).toThrow(message);
  });

  it('ignores parameters that would read local files or set server options', () => {
    const c = parseConnectionString('postgresql://u:p@db.example.com/db?sslrootcert=/etc/passwd&sslkey=/root/.ssh/id&options=-c%20x%3Dy&passfile=/x&service=s');
    expect(c).toEqual({ host: 'db.example.com', port: 5432, user: 'u', password: 'p', database: 'db' });
  });
});

describe('credentialsFromInput', () => {
  it('takes separate fields, with the default port', () => {
    expect(credentialsFromInput({ host: 'DB.Example.com.', user: 'u', password: 'p', database: 'd' })).toEqual({
      host: 'db.example.com',
      port: 5432,
      user: 'u',
      password: 'p',
      database: 'd',
      tls: {},
    });
  });

  it('refuses a connection string and fields together', () => {
    expect(() => credentialsFromInput({ connectionString: 'postgresql://u:p@h.example.com/d', host: 'other.example.com' })).toThrow(/not both/);
  });

  it('refuses a unix socket path as host', () => {
    expect(() => credentialsFromInput({ host: '/var/run/postgresql', user: 'u' })).toThrow(/host/);
  });

  it('carries the explicit trust and a pinned CA, nothing implicit', () => {
    expect(credentialsFromInput({ host: 'h.example.com', user: 'u', trustCertificate: true, caCertificate: PEM }).tls).toEqual({
      trustCertificate: true,
      ca: [PEM],
    });
    expect(credentialsFromInput({ host: 'h.example.com', user: 'u', trustCertificate: 'yes' as any }).tls).toEqual({});
  });

  it('refuses a CA that is not PEM', () => {
    expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', caCertificate: 'not a cert' })).toThrow(/PEM/);
    expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', caCertificate: `${PEM}\n/etc/passwd` })).toThrow(/PEM/);
  });
});

describe('describeCredentials', () => {
  it('never contains the password', () => {
    const c = credentialsFromInput({ connectionString: 'postgresql://reader:Very%2FSecret@db.example.com:5432/shop' });
    const label = describeCredentials(c);
    expect(label).toBe('reader@db.example.com:5432/shop');
    expect(label).not.toContain('Secret');
  });
});

describe('sealed form', () => {
  it('round-trips and re-checks every field', () => {
    const c = credentialsFromInput({ host: 'h.example.com', user: 'u', password: 'pw', database: 'd', trustCertificate: true });
    expect(deserializeCredentials(serializeCredentials(c))).toEqual(c);
    expect(() => deserializeCredentials(JSON.stringify({ h: '/tmp/sock', p: 5432, d: 'd', u: 'u', w: '' }))).toThrow();
  });
});

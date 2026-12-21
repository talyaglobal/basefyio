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

  it('decodes a URL-encoded password, defaults the port, and leaves the database empty when the string names none', () => {
    expect(parseConnectionString('postgres://neo:p%40ss%2Fw%3Ard@ep-cool.eu-central-1.aws.neon.tech')).toEqual({
      host: 'ep-cool.eu-central-1.aws.neon.tech',
      port: 5432,
      user: 'neo',
      password: 'p@ss/w:rd',
      database: '',
    });
    expect(parseConnectionString('postgres://neo:pw@db.example.com/?dbname=shop')).toMatchObject({ database: 'shop' });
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
    expect(credentialsFromInput({ host: 'h.example.com', user: 'u', database: 'd', trustCertificate: true, caCertificate: PEM }).tls).toEqual({
      trustCertificate: true,
      ca: [PEM],
    });
    expect(credentialsFromInput({ host: 'h.example.com', user: 'u', database: 'd', trustCertificate: 'yes' as any }).tls).toEqual({});
  });

  describe('no database', () => {
    it('is refused unless the caller lists databases (a start, a start check and the job always need one)', () => {
      expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u' })).toThrow('Enter the database name.');
      expect(() => credentialsFromInput({ connectionString: 'postgresql://u:p@h.example.com' })).toThrow('Enter the database name.');
      expect(credentialsFromInput({ host: 'h.example.com', user: 'u' }, { allowNoDatabase: true }).database).toBe('');
      expect(credentialsFromInput({ connectionString: 'postgresql://u:p@h.example.com/' }, { allowNoDatabase: true }).database).toBe('');
    });

    it('takes a picked database next to a connection string that names none, or the same one', () => {
      expect(credentialsFromInput({ connectionString: 'postgresql://u:p@h.example.com', database: 'shop' })).toMatchObject({ database: 'shop', host: 'h.example.com' });
      expect(credentialsFromInput({ connectionString: 'postgresql://u:p@h.example.com/shop', database: 'shop' }).database).toBe('shop');
      expect(() => credentialsFromInput({ connectionString: 'postgresql://u:p@h.example.com/shop', database: 'other' })).toThrow(/already names a database/);
      // The database alone never makes a string and fields "both"; a host still does.
      expect(() => credentialsFromInput({ connectionString: 'postgresql://u:p@h.example.com', database: 'shop', host: 'x.example.com' })).toThrow(/not both/);
    });

    it('checks a picked name like a typed one', () => {
      expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', database: 'a'.repeat(64) })).toThrow('Enter the database name.');
      expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', database: 'bad\nname' })).toThrow('Enter the database name.');
    });

    it('unseals an empty database only where listing is allowed', () => {
      const c = credentialsFromInput({ host: 'h.example.com', user: 'u', password: 'pw' }, { allowNoDatabase: true });
      const sealed = serializeCredentials(c);
      expect(deserializeCredentials(sealed, { allowNoDatabase: true })).toEqual(c);
      expect(() => deserializeCredentials(sealed)).toThrow('Enter the database name.');
      expect(describeCredentials(c)).toBe('u@h.example.com:5432');
    });
  });

  it('refuses a CA that is not PEM', () => {
    expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', database: 'd', caCertificate: 'not a cert' })).toThrow(/PEM/);
    expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', database: 'd', caCertificate: `${PEM}\n/etc/passwd` })).toThrow(/PEM/);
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

describe('ports outside the allow-list (#630)', () => {
  it.each([22, 80, 6443, 2375])('refuses port %i before any connection is made', (port) => {
    expect(() => credentialsFromInput({ host: 'db.example.com', port, database: 'db', user: 'u', password: 'p' })).toThrow(
      `Port ${port} is not allowed.`,
    );
    expect(() => parseConnectionString(`postgresql://u:p@db.example.com:${port}/db`)).toThrow(`Port ${port} is not allowed.`);
  });
  it('still accepts 5432, 443 and 6432', () => {
    for (const port of [5432, 443, 6432]) {
      expect(credentialsFromInput({ host: 'db.example.com', port, database: 'db', user: 'u', password: 'p' }).port).toBe(port);
    }
  });
});

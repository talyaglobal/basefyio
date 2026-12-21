import {
  credentialsFromInput,
  describeCredentials,
  deserializeCredentials,
  MysqlCredentialsError,
  parseConnectionString,
  serializeCredentials,
} from './mysql-credentials';

describe('MySQL connection strings', () => {
  it('reads user, password, host, port and database', () => {
    expect(parseConnectionString('mysql://app:p%40ss%3Aw@db.example.com:3307/shop')).toEqual({
      host: 'db.example.com', port: 3307, user: 'app', password: 'p@ss:w', database: 'shop',
    });
    expect(parseConnectionString('mariadb://u:pw@[2001:db8::1]/d')).toMatchObject({ host: '2001:db8::1', port: 3306 });
  });

  it('takes a PlanetScale-style string and ignores parameters it does not read', () => {
    expect(parseConnectionString('mysql://u:pw@aws.connect.psdb.cloud/app?ssl={"rejectUnauthorized":true}&sslaccept=strict')).toMatchObject({
      host: 'aws.connect.psdb.cloud', database: 'app',
    });
  });

  it.each([
    ['mysql://u:pw@h.example.com/d?ssl-mode=DISABLED', /always connects over TLS/],
    ['mysql://u:pw@h.example.com/d?sslmode=disable', /always connects over TLS/],
    ['mysql://u:pw@h.example.com/d?ssl=false', /always connects over TLS/],
    ['mysql://u:pw@h.example.com/d?socketPath=/var/run/mysqld.sock', /address part/],
    ['mysql://u:pw@h.example.com/d?host=10.0.0.1', /address part/],
    ['mysql://u:pw@a.example.com,b.example.com/d', /one host/],
    ['postgres://u:pw@h.example.com/d', /must start with mysql:\/\//],
    ['mysql://u:pw@h.example.com:99999/d', /port/],
    ['mysql://u:pw@/d', /no host/],
    ['mysql://u:pw@h.example.com/../etc', /database/],
    ['mysql://:pw@h.example.com/d', /user name/],
    ['mysql://u:pw@h.exa\nmple.com/d', /not valid/],
  ])('refuses %s', (s, message) => {
    expect(() => parseConnectionString(s)).toThrow(message);
  });
});

describe('MySQL credentials from a request', () => {
  it('fields, with the default port', () => {
    expect(credentialsFromInput({ host: 'DB.Example.com.', user: 'u', password: 'pw', database: 'shop' })).toEqual({
      host: 'db.example.com', port: 3306, user: 'u', password: 'pw', database: 'shop', tls: {},
    });
  });

  it('needs the database, unless the caller lists the databases (a validate); a start, its check and the job always need one', () => {
    expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', password: 'pw' })).toThrow(/database/);
    expect(() => credentialsFromInput({ connectionString: 'mysql://u:pw@h.example.com/' })).toThrow(/database/);
    expect(parseConnectionString('mysql://u:pw@h.example.com/')).toMatchObject({ database: '' });
    expect(credentialsFromInput({ host: 'h.example.com', user: 'u', password: 'pw' }, { allowNoDatabase: true }).database).toBe('');
    expect(credentialsFromInput({ connectionString: 'mysql://u:pw@h.example.com' }, { allowNoDatabase: true }).database).toBe('');
    // A name the server could not have is refused either way.
    expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', database: 'a/b' }, { allowNoDatabase: true })).toThrow(/database/);
  });

  it('a picked database may come next to a string that names none (or the same one)', () => {
    expect(credentialsFromInput({ connectionString: 'mysql://u:pw@h.example.com', database: 'shop' })).toMatchObject({ host: 'h.example.com', database: 'shop' });
    expect(credentialsFromInput({ connectionString: 'mysql://u:pw@h.example.com/shop', database: 'shop' }).database).toBe('shop');
    expect(() => credentialsFromInput({ connectionString: 'mysql://u:pw@h.example.com/shop', database: 'other' })).toThrow(/already names a database/);
  });

  it('unseals an empty database only where listing is allowed', () => {
    const c = credentialsFromInput({ host: 'h.example.com', user: 'u', password: 'pw' }, { allowNoDatabase: true });
    expect(describeCredentials(c)).toBe('u@h.example.com:3306');
    expect(deserializeCredentials(serializeCredentials(c), { allowNoDatabase: true })).toEqual(c);
    expect(() => deserializeCredentials(serializeCredentials(c))).toThrow(/database/);
  });

  it('a string or fields, not both', () => {
    expect(() => credentialsFromInput({ connectionString: 'mysql://u:p@h.example.com/d', host: 'x.example.com' })).toThrow(MysqlCredentialsError);
  });

  it('refuses a socket path as host and a bad CA', () => {
    expect(() => credentialsFromInput({ host: '/tmp/mysql.sock', user: 'u', database: 'd' })).toThrow(/host/);
    expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', database: 'd', caCertificate: 'not a pem' })).toThrow(/PEM/);
  });

  it('carries the explicit trust choice and a pinned CA', () => {
    const pem = '-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----';
    expect(credentialsFromInput({ host: 'h.example.com', user: 'u', database: 'd', trustCertificate: true, caCertificate: pem }).tls).toEqual({
      ca: [pem],
      trustCertificate: true,
    });
  });

  it('describes without the password and round-trips the sealed form', () => {
    const c = credentialsFromInput({ host: 'h.example.com', port: 3307, user: 'u', password: 'secret-pw', database: 'd', trustCertificate: true });
    expect(describeCredentials(c)).toBe('u@h.example.com:3307/d');
    expect(describeCredentials(c)).not.toContain('secret-pw');
    expect(deserializeCredentials(serializeCredentials(c))).toEqual(c);
  });
});

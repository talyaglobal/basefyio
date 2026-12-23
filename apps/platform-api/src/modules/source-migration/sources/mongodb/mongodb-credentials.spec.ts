import {
  checkDatabaseName,
  deserializeMongoCredentials,
  describeMongoCredentials,
  effectiveAuthSource,
  MAX_MONGO_SEEDS,
  MongoCredentialsError,
  mongoCredentialsFromInput,
  parseMongoConnectionString,
  primaryHostKey,
  serializeMongoCredentials,
} from './mongodb-credentials';

const PEM = '-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUZm9v\n-----END CERTIFICATE-----\n';

describe('parseMongoConnectionString', () => {
  it('reads a plain seed list with user, password, path database and options', () => {
    const c = parseMongoConnectionString('mongodb://reader:s%40cret@db1.example.com:27018,db2.example.com/shop?authSource=admin&retryWrites=true&w=majority');
    expect(c).toEqual({
      srv: false,
      hosts: [
        { host: 'db1.example.com', port: 27018 },
        { host: 'db2.example.com', port: 27017 },
      ],
      username: 'reader',
      password: 's@cret',
      authSource: 'admin',
      pathDatabase: 'shop',
    });
  });

  it('reads an SRV address (one name, no port)', () => {
    const c = parseMongoConnectionString('mongodb+srv://u:p@Cluster0.AB1cd.mongodb.net/?appName=x');
    expect(c.srv).toBe(true);
    expect(c.hosts).toEqual([{ host: 'cluster0.ab1cd.mongodb.net', port: 0 }]);
  });

  it('accepts an unencoded "@" in the password (the last one ends the user part)', () => {
    expect(parseMongoConnectionString('mongodb://u:p@ss@db.example.com/').password).toBe('p@ss');
  });

  it('reads IPv6 in brackets and refuses it without', () => {
    expect(parseMongoConnectionString('mongodb://[2001:db8::1]:27017/').hosts).toEqual([{ host: '2001:db8::1', port: 27017 }]);
    expect(() => parseMongoConnectionString('mongodb://2001:db8::1/')).toThrow('brackets');
  });

  it('keeps SCRAM mechanisms and drops DEFAULT', () => {
    expect(parseMongoConnectionString('mongodb://u:p@h.example.com/?authMechanism=SCRAM-SHA-256').authMechanism).toBe('SCRAM-SHA-256');
    expect(parseMongoConnectionString('mongodb://u:p@h.example.com/?authMechanism=DEFAULT').authMechanism).toBeUndefined();
  });

  it('allows tls=true and checks-on (=false) for the TLS options', () => {
    expect(() => parseMongoConnectionString('mongodb://h.example.com/?tls=true&ssl=true&tlsInsecure=false&tlsAllowInvalidCertificates=false')).not.toThrow();
  });

  it.each([
    ['empty', ''],
    ['another scheme', 'postgres://u:p@h.example.com/db'],
    ['http', 'http://h.example.com'],
    ['no host', 'mongodb:///db'],
    ['empty host in list', 'mongodb://a.example.com,,b.example.com/'],
    ['a unix socket', 'mongodb://%2Ftmp%2Fmongodb-27017.sock/'],
    ['a path in the host', 'mongodb://h.example.com%2Fx/'],
    ['port 0', 'mongodb://h.example.com:0/'],
    ['port too large', 'mongodb://h.example.com:70000/'],
    ['port not a number', 'mongodb://h.example.com:27a/'],
    ['SRV with a port', 'mongodb+srv://c.example.com:27017/'],
    ['SRV with two hosts', 'mongodb+srv://a.example.com,b.example.com/'],
    ['SRV with an address', 'mongodb+srv://1.2.3.4/'],
    ['a control character', 'mongodb://h.example.com/\u0000'],
    ['a newline', 'mongodb://h.example.com/db\nx'],
    ['bad percent encoding', 'mongodb://u:%zz@h.example.com/'],
    ['a password without a user', 'mongodb://:p@h.example.com/'],
    ['too long', `mongodb://h.example.com/?appName=${'x'.repeat(5000)}`],
    ['too many hosts', `mongodb://${Array.from({ length: MAX_MONGO_SEEDS + 1 }, (_, i) => `h${i}.example.com`).join(',')}/`],
    ['tls off', 'mongodb://h.example.com/?tls=false'],
    ['ssl off', 'mongodb://h.example.com/?ssl=false'],
    ['tls not a boolean', 'mongodb://h.example.com/?tls=maybe'],
    ['tlsInsecure', 'mongodb://h.example.com/?tlsInsecure=true'],
    ['invalid certificates allowed', 'mongodb://h.example.com/?tlsAllowInvalidCertificates=true'],
    ['invalid host names allowed', 'mongodb://h.example.com/?tlsAllowInvalidHostnames=true'],
    ['a CA file on our server', 'mongodb://h.example.com/?tlsCAFile=/etc/ssl/private/key.pem'],
    ['a client key file', 'mongodb://h.example.com/?tlsCertificateKeyFile=/var/run/secrets/token'],
    ['a proxy', 'mongodb://h.example.com/?proxyHost=10.0.0.1&proxyPort=1080'],
    ['zlib compression', 'mongodb://h.example.com/?compressors=zlib'],
    ['snappy behind none', 'mongodb://h.example.com/?compressors=none,snappy'],
    ['load balanced', 'mongodb://h.example.com/?loadBalanced=true'],
    ['X.509', 'mongodb://h.example.com/?authMechanism=MONGODB-X509'],
    ['Kerberos', 'mongodb://u@h.example.com/?authMechanism=GSSAPI'],
    ['AWS', 'mongodb://h.example.com/?authMechanism=MONGODB-AWS'],
    ['OIDC', 'mongodb://h.example.com/?authMechanism=MONGODB-OIDC'],
    ['mechanism properties', 'mongodb://h.example.com/?authMechanismProperties=TOKEN_RESOURCE:x'],
    ['an unknown option', 'mongodb://h.example.com/?autoEncryption=1'],
    ['a repeated option', 'mongodb://h.example.com/?authSource=a&authSource=b'],
    ['an authSource with a slash', 'mongodb://h.example.com/?authSource=a%2Fb'],
    ['a bad path database', 'mongodb://h.example.com/a.b'],
  ])('refuses %s', (_what, s) => {
    expect(() => parseMongoConnectionString(s)).toThrow(MongoCredentialsError);
  });

  it('messages name the option but never echo a value', () => {
    let msg = '';
    try {
      parseMongoConnectionString('mongodb://u:TopSecret@h.example.com/?weird<script>=TopSecret');
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('weirdscript');
    expect(msg).not.toContain('TopSecret');
    expect(msg).not.toContain('<');
  });
});

describe('mongoCredentialsFromInput', () => {
  it('takes the database field before the path, and the path when the field is empty', () => {
    expect(mongoCredentialsFromInput({ connectionString: 'mongodb://h.example.com/shop', database: 'crm' }).database).toBe('crm');
    expect(mongoCredentialsFromInput({ connectionString: 'mongodb://h.example.com/shop' }).database).toBe('shop');
  });

  it('a path of admin is only the sign-in database', () => {
    const c = mongoCredentialsFromInput({ connectionString: 'mongodb://u:p@h.example.com/admin', database: 'shop' });
    expect(c.database).toBe('shop');
    expect(effectiveAuthSource(c)).toBe('admin');
    expect(() => mongoCredentialsFromInput({ connectionString: 'mongodb://u:p@h.example.com/admin' })).toThrow('Enter the database');
  });

  it.each([['admin'], ['local'], ['config'], ['a/b'], ['a b'], ['a$b'], ['x'.repeat(64)]])('refuses the database %s', (db) => {
    expect(() => mongoCredentialsFromInput({ connectionString: 'mongodb://h.example.com/', database: db })).toThrow(MongoCredentialsError);
  });

  it('carries the trust choice and a pasted CA, and refuses a CA that is not PEM', () => {
    const c = mongoCredentialsFromInput({ connectionString: 'mongodb://h.example.com/', database: 'd', trustCertificate: true, caCertificate: PEM });
    expect(c.tls).toEqual({ trustCertificate: true, ca: [PEM.trim()] });
    expect(() => mongoCredentialsFromInput({ connectionString: 'mongodb://h.example.com/', database: 'd', caCertificate: '/etc/ssl/ca.pem' })).toThrow('PEM');
  });

  it('a validate may leave the database out (it then lists them); a start may not', () => {
    const list = { allowNoDatabase: true };
    expect(mongoCredentialsFromInput({ connectionString: 'mongodb://u:p@h.example.com/' }, list).database).toBe('');
    expect(mongoCredentialsFromInput({ connectionString: 'mongodb://u:p@h.example.com' }, list).database).toBe('');
    expect(mongoCredentialsFromInput({ connectionString: 'mongodb://u:p@h.example.com/admin', database: '  ' }, list).database).toBe('');
    // A database in the field or the path is used as before; a bad one is still refused.
    expect(mongoCredentialsFromInput({ connectionString: 'mongodb://u:p@h.example.com/shop' }, list).database).toBe('shop');
    expect(mongoCredentialsFromInput({ connectionString: 'mongodb://u:p@h.example.com/', database: 'crm' }, list).database).toBe('crm');
    expect(() => mongoCredentialsFromInput({ connectionString: 'mongodb://h.example.com/', database: 'local' }, list)).toThrow(MongoCredentialsError);
    expect(() => mongoCredentialsFromInput({ connectionString: 'mongodb://u:p@h.example.com/' })).toThrow('Enter the database to copy.');
  });

  it('needs a connection string', () => {
    expect(() => mongoCredentialsFromInput({ database: 'd' })).toThrow('Enter the connection string.');
  });
});

describe('auth source, description, sealing', () => {
  it('auth source: string, then TXT, then path, then admin', () => {
    expect(effectiveAuthSource({ authSource: 'a', pathDatabase: 'p' }, 't')).toBe('a');
    expect(effectiveAuthSource({ pathDatabase: 'p' }, 't')).toBe('t');
    expect(effectiveAuthSource({ pathDatabase: 'p' })).toBe('p');
    expect(effectiveAuthSource({})).toBe('admin');
  });

  it('the description never holds the password', () => {
    const c = mongoCredentialsFromInput({ connectionString: 'mongodb://reader:Hidden-PW@a.example.com,b.example.com:27018/', database: 'shop' });
    expect(describeMongoCredentials(c)).toBe('reader@a.example.com:27017 +1/shop');
    expect(describeMongoCredentials(c)).not.toContain('Hidden-PW');
    expect(primaryHostKey(c)).toBe('a.example.com:27017,b.example.com:27018');
    const s = mongoCredentialsFromInput({ connectionString: 'mongodb+srv://r:Hidden-PW@c.ab.example.net/', database: 'shop' });
    expect(describeMongoCredentials(s)).toBe('r@c.ab.example.net (SRV)/shop');
  });

  it('seals and unseals round trip, and checks again on the way out', () => {
    const c = mongoCredentialsFromInput({ connectionString: 'mongodb://u:p@h.example.com/?authSource=x&authMechanism=SCRAM-SHA-1', database: 'shop', trustCertificate: true });
    expect(deserializeMongoCredentials(serializeMongoCredentials(c))).toEqual(c);
    const bad = JSON.parse(serializeMongoCredentials(c));
    bad.h = [{ host: 'h.example.com/../x', port: 27017 }];
    expect(() => deserializeMongoCredentials(JSON.stringify(bad))).toThrow(MongoCredentialsError);
  });

  it('an empty database unseals only where a listing is allowed', () => {
    const sealed = serializeMongoCredentials(mongoCredentialsFromInput({ connectionString: 'mongodb://u:p@h.example.com/' }, { allowNoDatabase: true }));
    expect(deserializeMongoCredentials(sealed, { allowNoDatabase: true }).database).toBe('');
    expect(() => deserializeMongoCredentials(sealed)).toThrow('Enter the database to copy.');
  });

  it('checkDatabaseName trims and accepts a normal name', () => {
    expect(checkDatabaseName('  shop_2 ')).toBe('shop_2');
  });
});

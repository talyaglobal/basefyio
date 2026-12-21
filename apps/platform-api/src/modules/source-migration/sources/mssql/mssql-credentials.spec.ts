import {
  credentialsFromInput,
  describeCredentials,
  deserializeCredentials,
  MssqlCredentialsError,
  parseConnectionString,
  serializeCredentials,
} from './mssql-credentials';

const PEM = '-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIUQ==\n-----END CERTIFICATE-----';

describe('SQL Server connection strings', () => {
  it('reads the URL form (mssql:// and sqlserver://), default port 1433', () => {
    expect(parseConnectionString('mssql://reader:p%40ss@SQL.Example.com/shop')).toEqual({
      host: 'sql.example.com', port: 1433, user: 'reader', password: 'p@ss', database: 'shop',
    });
    expect(parseConnectionString('sqlserver://reader:pw@sql.example.com:14330/Shop%20DB?encrypt=true')).toMatchObject({ port: 14330, database: 'Shop DB' });
    expect(parseConnectionString('mssql://reader:pw@[2001:db8::1]:1433/shop')).toMatchObject({ host: '2001:db8::1', port: 1433 });
  });

  it('reads the ADO.NET form the Azure portal gives', () => {
    const s =
      'Server=tcp:myserver.database.windows.net,1433;Initial Catalog=mydb;Persist Security Info=False;User ID=admin@myserver;Password={p;a}}ss};MultipleActiveResultSets=False;Encrypt=True;TrustServerCertificate=False;Connection Timeout=30;';
    expect(parseConnectionString(s)).toEqual({ host: 'myserver.database.windows.net', port: 1433, user: 'admin@myserver', password: 'p;a}ss', database: 'mydb' });
    expect(parseConnectionString('Data Source=sql.example.com;Database=shop;UID=u;PWD=x')).toMatchObject({ host: 'sql.example.com', port: 1433, user: 'u', database: 'shop' });
  });

  it('reads the JDBC form', () => {
    expect(parseConnectionString('jdbc:sqlserver://sql.example.com:1444;databaseName=shop;user=u;password=pw;encrypt=true')).toEqual({
      host: 'sql.example.com', port: 1444, user: 'u', password: 'pw', database: 'shop',
    });
  });

  it.each([
    ['mssql://u:p@sql.example.com/shop?encrypt=false', /always connects with encryption/],
    ['Server=sql.example.com;Database=d;User ID=u;Password=p;Encrypt=Optional', /always connects with encryption/],
    ['jdbc:sqlserver://sql.example.com;databaseName=d;user=u;password=p;encrypt=false', /always connects with encryption/],
    ['Server=sql.example.com;Database=d;Integrated Security=SSPI', /Only SQL Server logins/],
    ['Server=sql.example.com;Database=d;User ID=u;Authentication=Active Directory Password', /Only SQL Server logins/],
    ['Server=sql.example.com\\SQLEXPRESS;Database=d;User ID=u;Password=p', /instance name/],
    ['mssql://u:p@sql.example.com/SQLEXPRESS/shop', /instance name/],
    ['Server=np:\\\\.\\pipe\\sql\\query;Database=d;User ID=u', /over TCP/],
    ['Server=a.example.com;Failover Partner=b.example.com;Database=d;User ID=u;Password=p', /one server/],
    ['jdbc:sqlserver://;serverName=sql.example.com;databaseName=d;user=u', /no host|address part/],
    ['mssql://u:p@sql.example.com/shop?port=1', /address part/],
    ['mssql://u:p@a.example.com,b.example.com/shop', /one host/],
    ['postgres://u:p@sql.example.com/shop', /must start with mssql/],
    ['mssql://u:p@sql.example.com:99999/shop', /port/],
    ['mssql://:p@sql.example.com/shop', /user name/],
    ['just text', /must start with mssql/],
  ])('refuses %s', (s, message) => {
    expect(() => parseConnectionString(s)).toThrow(MssqlCredentialsError);
    expect(() => parseConnectionString(s)).toThrow(message);
  });

  it('ignores TrustServerCertificate in a string: trusting is the explicit choice only', () => {
    const c = credentialsFromInput({ connectionString: 'Server=sql.example.com;Database=d;User ID=u;Password=p;TrustServerCertificate=True' });
    expect(c.tls).toEqual({});
  });
});

describe('credentials from a request', () => {
  it('fields: checked, the port defaults to 1433, the TLS choice and the CA carried', () => {
    const c = credentialsFromInput({ host: 'SQL.example.com.', user: 'reader', password: 'pw', database: 'shop', trustCertificate: true, caCertificate: PEM });
    expect(c).toEqual({ host: 'sql.example.com', port: 1433, user: 'reader', password: 'pw', database: 'shop', tls: { trustCertificate: true, ca: [PEM] } });
  });

  it('a string and fields together are refused; a bad CA is refused', () => {
    expect(() => credentialsFromInput({ connectionString: 'mssql://u:p@h.example.com/d', host: 'x.example.com' })).toThrow(/either a connection string/);
    expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', database: 'd', caCertificate: 'not a pem' })).toThrow(/PEM/);
    expect(() => credentialsFromInput({ host: 'h.example.com\\INST', user: 'u', database: 'd' })).toThrow(/instance name/);
    expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', database: ' d' })).toThrow(/database/);
    expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', database: 'd', password: 'x'.repeat(129) })).toThrow(/too long/);
  });

  it('needs the database, unless the caller lists the databases (a validate); a start, its check and the job always need one', () => {
    expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', password: 'pw' })).toThrow(/database/);
    expect(() => credentialsFromInput({ connectionString: 'mssql://u:p@sql.example.com/' })).toThrow(/database/);
    expect(() => credentialsFromInput({ connectionString: 'Server=tcp:sql.example.com,1433;User ID=u;Password=p' })).toThrow(/database/);
    for (const raw of ['mssql://u:p@sql.example.com/', 'Server=tcp:sql.example.com,1433;User ID=u;Password=p', 'jdbc:sqlserver://sql.example.com:1433;user=u;password=p']) {
      expect(parseConnectionString(raw).database).toBe('');
      expect(credentialsFromInput({ connectionString: raw }, { allowNoDatabase: true }).database).toBe('');
    }
    expect(credentialsFromInput({ host: 'h.example.com', user: 'u', password: 'pw' }, { allowNoDatabase: true }).database).toBe('');
    expect(() => credentialsFromInput({ host: 'h.example.com', user: 'u', database: ' d' }, { allowNoDatabase: true })).toThrow(/database/);
  });

  it('a picked database may come next to a string that names none (or the same one)', () => {
    expect(credentialsFromInput({ connectionString: 'Server=tcp:sql.example.com,1433;User ID=u;Password=p', database: 'shop' })).toMatchObject({ host: 'sql.example.com', database: 'shop' });
    expect(credentialsFromInput({ connectionString: 'mssql://u:p@sql.example.com/shop', database: 'shop' }).database).toBe('shop');
    expect(() => credentialsFromInput({ connectionString: 'mssql://u:p@sql.example.com/shop', database: 'other' })).toThrow(/already names a database/);
  });

  it('unseals an empty database only where listing is allowed', () => {
    const c = credentialsFromInput({ host: 'sql.example.com', user: 'u', password: 'pw' }, { allowNoDatabase: true });
    expect(describeCredentials(c)).toBe('u@sql.example.com:1433');
    expect(deserializeCredentials(serializeCredentials(c), { allowNoDatabase: true })).toEqual(c);
    expect(() => deserializeCredentials(serializeCredentials(c))).toThrow(/database/);
  });

  it('describes without the password, and survives the sealed round trip', () => {
    const c = credentialsFromInput({ host: 'sql.example.com', user: 'reader', password: 'S3cret!', database: 'shop' });
    expect(describeCredentials(c)).toBe('reader@sql.example.com:1433/shop');
    expect(describeCredentials(c)).not.toContain('S3cret');
    expect(deserializeCredentials(serializeCredentials(c))).toEqual(c);
    expect(() => deserializeCredentials(JSON.stringify({ h: 'localhost\\x', p: 1, d: 'd', u: 'u', w: '' }))).toThrow();
  });
});

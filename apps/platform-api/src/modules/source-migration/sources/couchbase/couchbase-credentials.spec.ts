import {
  CHOOSE_BUCKET,
  COUCHBASE_QUERY_TLS_PORT,
  couchbaseCredentialsFromInput,
  CouchbaseCredentialsError,
  describeCouchbaseCredentials,
  deserializeCouchbaseCredentials,
  isBucketName,
  isKeyspaceName,
  parseConnectionString,
  serializeCouchbaseCredentials,
} from './couchbase-credentials';

const base = { bucket: 'travel-sample', username: 'reader', password: 'pw-secret-1' };

describe('Couchbase connection strings', () => {
  it('reads the hosts of a couchbases:// string and ignores its parameters', () => {
    expect(parseConnectionString('couchbases://cb.abc.cloud.couchbase.com?ssl=no_verify&network=external')).toEqual({
      hosts: ['cb.abc.cloud.couchbase.com'],
      port: COUCHBASE_QUERY_TLS_PORT,
    });
    expect(parseConnectionString('couchbases://n1.example.com,N2.example.com,n1.example.com').hosts).toEqual(['n1.example.com', 'n2.example.com']);
    expect(parseConnectionString('couchbases://[2001:db8::1]').hosts).toEqual(['2001:db8::1']);
    expect(parseConnectionString('couchbases://n1.example.com:18093').port).toBe(18093);
  });

  it('refuses plain couchbase://, other schemes, a login in the string, data-service ports and too many hosts', () => {
    expect(() => parseConnectionString('couchbase://cb.example.com')).toThrow(/TLS/);
    expect(() => parseConnectionString('http://cb.example.com')).toThrow(CouchbaseCredentialsError);
    expect(() => parseConnectionString('couchbases://user:pw@cb.example.com')).toThrow(/own fields/);
    expect(() => parseConnectionString('couchbases://cb.example.com:11207')).toThrow(/Query service/);
    expect(() => parseConnectionString('couchbases://cb.example.com:8091')).toThrow(/Query service/);
    expect(() => parseConnectionString(`couchbases://${Array.from({ length: 9 }, (_, i) => `n${i}.example.com`).join(',')}`)).toThrow(/at most 8/);
    expect(() => parseConnectionString('couchbases://cb.example.com/\u0000')).toThrow();
    expect(() => parseConnectionString('couchbases://bad_host!')).toThrow(/host/);
  });
});

describe('Couchbase credentials', () => {
  it('takes a host and port instead of a string, default port 18093', () => {
    expect(couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com' })).toMatchObject({ hosts: ['cb.example.com'], port: 18093, bucket: 'travel-sample' });
    expect(couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com', port: 443 }).port).toBe(443);
  });

  it('refuses a string together with a host or a port, and neither', () => {
    expect(() => couchbaseCredentialsFromInput({ ...base, connectionString: 'couchbases://a.example.com', host: 'b.example.com' })).toThrow(/not both/);
    expect(() => couchbaseCredentialsFromInput({ ...base, connectionString: 'couchbases://a.example.com', port: 18093 })).toThrow(/port/);
    expect(() => couchbaseCredentialsFromInput({ ...base })).toThrow(/connection string or the host/);
  });

  it('checks the bucket, user and certificate', () => {
    expect(() => couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com', bucket: 'a`b' })).toThrow(/bucket/);
    expect(() => couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com', bucket: '' })).toThrow(/bucket/);
    expect(() => couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com', username: '' })).toThrow(/user name/);
    expect(() => couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com', caCertificate: 'not a pem' })).toThrow(/PEM/);
    const pem = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----';
    expect(couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com', caCertificate: pem }).tls).toEqual({ ca: [pem] });
    expect(couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com', trustCertificate: true }).tls).toEqual({ trustCertificate: true });
  });

  it('names that cannot hold a backtick, a dot or a space, and the system scope is no keyspace name to copy', () => {
    for (const bad of ['a`b', 'a b', 'a.b', '', '_x', '%x']) expect(isKeyspaceName(bad)).toBe(false);
    for (const good of ['_default', 'inventory', 'my-coll_1', 'a%b']) expect(isKeyspaceName(good)).toBe(true);
    expect(isBucketName('travel-sample.v2')).toBe(true);
    expect(isBucketName('a`b')).toBe(false);
  });

  it('describes a source without its password, and survives the sealed round trip', () => {
    const c = couchbaseCredentialsFromInput({ ...base, connectionString: 'couchbases://n1.example.com,n2.example.com', trustCertificate: true });
    const label = describeCouchbaseCredentials(c);
    expect(label).toBe('reader@n1.example.com (+1):18093/travel-sample');
    expect(label).not.toContain('pw-secret-1');
    expect(deserializeCouchbaseCredentials(serializeCouchbaseCredentials(c))).toEqual(c);
  });

  it('checks the sealed form again when it is read back (a tampered job cannot name another bucket form)', () => {
    const c = couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com' });
    const raw = JSON.parse(serializeCouchbaseCredentials(c));
    expect(() => deserializeCouchbaseCredentials(JSON.stringify({ ...raw, b: 'x`; DROP' }))).toThrow(CouchbaseCredentialsError);
    expect(() => deserializeCouchbaseCredentials(JSON.stringify({ ...raw, h: [] }))).toThrow(CouchbaseCredentialsError);
  });

  it('a bucket is required, except for a validate that lists the buckets (and only there)', () => {
    expect(() => couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com', bucket: '' })).toThrow(CHOOSE_BUCKET);
    expect(() => couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com', bucket: undefined })).toThrow(CHOOSE_BUCKET);
    const listing = couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com', bucket: '  ' }, { allowNoBucket: true });
    expect(listing.bucket).toBe('');
    // A bad name is still refused when the bucket may be left out.
    expect(() => couchbaseCredentialsFromInput({ ...base, host: 'cb.example.com', bucket: 'a`b' }, { allowNoBucket: true })).toThrow(/bucket/);
    const sealed = serializeCouchbaseCredentials(listing);
    // Read back strictly (start checks, the job) it needs a bucket; only the validate probe may go without.
    expect(() => deserializeCouchbaseCredentials(sealed)).toThrow(CHOOSE_BUCKET);
    expect(deserializeCouchbaseCredentials(sealed, { allowNoBucket: true })).toEqual(listing);
  });
});

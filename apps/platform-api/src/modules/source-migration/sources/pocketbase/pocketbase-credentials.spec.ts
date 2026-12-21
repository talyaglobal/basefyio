import {
  describePocketbaseCredentials,
  deserializePocketbaseCredentials,
  parsePocketbaseUrl,
  PocketbaseCredentialsError,
  pocketbaseCredentialsFromInput,
  pocketbaseSecrets,
  serializePocketbaseCredentials,
} from './pocketbase-credentials';

const PEM = '-----BEGIN CERTIFICATE-----\nMIIBszCCAVmgAwIBAgIU\n-----END CERTIFICATE-----';

describe('the PocketBase address', () => {
  it('takes https with a host, a port and a path prefix; the dashboard and API paths are dropped', () => {
    expect(parsePocketbaseUrl('https://pb.example.com')).toEqual({ url: 'https://pb.example.com', host: 'pb.example.com', port: 443 });
    expect(parsePocketbaseUrl(' https://PB.Example.com:8090/ ')).toEqual({ url: 'https://pb.example.com:8090', host: 'pb.example.com', port: 8090 });
    expect(parsePocketbaseUrl('https://pb.example.com:443/_/')).toMatchObject({ url: 'https://pb.example.com', port: 443 });
    expect(parsePocketbaseUrl('https://example.com/pb/api')).toMatchObject({ url: 'https://example.com/pb' });
    expect(parsePocketbaseUrl('https://[2001:db8::1]:8443').url).toBe('https://[2001:db8::1]:8443');
  });

  it.each([
    ['http://pb.example.com', /TLS/],
    ['pb.example.com', /https:\/\//],
    ['ftp://pb.example.com', /https:\/\//],
    ['https://user:pw@pb.example.com', /own fields/],
    ['https://pb.example.com/?x=1', /query/],
    ['https://pb.example.com/#a', /fragment/],
    ['https://pb.example.com:22', /port/],
    ['https://pb.example.com:80', /port/],
    ['https://pb.example.com/a b', /path|not valid/],
    ['https://pb.example.com/a%20b', /path/],
    ['https://pb.exa\nmple.com', /not valid/],
    ['', /Enter/],
  ])('refuses %p', (url, message) => {
    expect(() => parsePocketbaseUrl(url)).toThrow(message);
  });
});

describe('the login', () => {
  const base = { url: 'https://pb.example.com' };

  it('an email and password, or a token, never both', () => {
    expect(pocketbaseCredentialsFromInput({ ...base, email: ' admin@example.com ', password: 'p w' })).toMatchObject({ email: 'admin@example.com', password: 'p w', tls: {} });
    expect(pocketbaseCredentialsFromInput({ ...base, token: 'the-token' })).toMatchObject({ token: 'the-token' });
    expect(() => pocketbaseCredentialsFromInput({ ...base, token: 'pbtok.a.b', email: 'a@b.c' })).toThrow(/not both/);
    expect(() => pocketbaseCredentialsFromInput({ ...base, email: 'admin@example.com' })).toThrow(/password/);
    expect(() => pocketbaseCredentialsFromInput({ ...base, email: 'admin', password: 'x' })).toThrow(/email/);
    expect(() => pocketbaseCredentialsFromInput({ ...base, token: 'a b' })).toThrow(/token/);
    expect(() => pocketbaseCredentialsFromInput({ ...base })).toThrow(PocketbaseCredentialsError);
  });

  it('certificate options: PEM only, and the trust choice only when true', () => {
    const c = pocketbaseCredentialsFromInput({ ...base, email: 'a@b.co', password: 'x', caCertificate: PEM, trustCertificate: true });
    expect(c.tls).toEqual({ ca: [PEM], trustCertificate: true });
    expect(pocketbaseCredentialsFromInput({ ...base, email: 'a@b.co', password: 'x', trustCertificate: 'yes' as any }).tls).toEqual({});
    expect(() => pocketbaseCredentialsFromInput({ ...base, email: 'a@b.co', password: 'x', caCertificate: 'not a pem' })).toThrow(/PEM/);
  });

  it('round-trips sealed, describes without secrets, and lists the secrets', () => {
    const c = pocketbaseCredentialsFromInput({ url: 'https://pb.example.com:8090/pb', email: 'admin@example.com', password: 'Sup3r-Secret!', caCertificate: PEM });
    expect(deserializePocketbaseCredentials(serializePocketbaseCredentials(c))).toEqual(c);
    const t = pocketbaseCredentialsFromInput({ url: 'https://pb.example.com', token: 'tok.en.sig' });
    expect(deserializePocketbaseCredentials(serializePocketbaseCredentials(t))).toEqual(t);
    expect(describePocketbaseCredentials(c)).toBe('admin@example.com@pb.example.com:8090/pb');
    expect(describePocketbaseCredentials(t)).toBe('token@pb.example.com');
    expect(pocketbaseSecrets(c)).toEqual(['Sup3r-Secret!']);
    expect(pocketbaseSecrets(t)).toEqual(['tok.en.sig']);
  });
});

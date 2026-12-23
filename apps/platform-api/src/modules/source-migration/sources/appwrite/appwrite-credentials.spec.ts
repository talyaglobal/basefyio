import {
  appwriteCredentialsFromInput,
  appwriteSecrets,
  AppwriteCredentialsError,
  describeAppwriteCredentials,
  deserializeAppwriteCredentials,
  parseAppwriteEndpoint,
  serializeAppwriteCredentials,
} from './appwrite-credentials';

const KEY = 'standard_0123456789abcdef';
const input = (over: Record<string, unknown> = {}) => ({ endpoint: 'https://cloud.appwrite.io/v1', projectId: 'shop-project', apiKey: KEY, ...over });

describe('the Appwrite endpoint', () => {
  it.each([
    ['https://cloud.appwrite.io/v1', 'https://cloud.appwrite.io', 443],
    ['https://fra.cloud.appwrite.io/v1/', 'https://fra.cloud.appwrite.io', 443],
    ['https://appwrite.example.com', 'https://appwrite.example.com', 443],
    ['https://Example.COM:8443/appwrite/v1', 'https://example.com:8443/appwrite', 8443],
  ])('%s is read as %s', (raw, url, port) => {
    expect(parseAppwriteEndpoint(raw)).toMatchObject({ url, port });
  });

  it.each([
    ['', /Enter the Appwrite endpoint/],
    ['http://cloud.appwrite.io/v1', /over TLS/],
    ['cloud.appwrite.io/v1', /https:\/\//],
    ['https://user:pw@cloud.appwrite.io/v1', /own field/],
    ['https://cloud.appwrite.io/v1?project=x', /query/],
    ['https://cloud.appwrite.io/v1#x', /fragment/],
    ['https://cloud.appwrite.io:80/v1', /port/],
    ['https://cloud.appwrite.io:1023/v1', /port/],
    ['https://cloud.appwrite.io/a%20b', /path/],
    ['https://under_score.example.com/v1', /host/],
    [`https://cloud.appwrite.io/${'a'.repeat(600)}`, /not valid/],
  ])('refuses %p', (raw, message) => {
    expect(() => parseAppwriteEndpoint(raw)).toThrow(message);
  });
});

describe('the Appwrite credentials', () => {
  it('reads the project, the key and an optional database', () => {
    expect(appwriteCredentialsFromInput(input())).toEqual({
      url: 'https://cloud.appwrite.io', host: 'cloud.appwrite.io', port: 443, projectId: 'shop-project', apiKey: KEY, tls: {},
    });
    expect(appwriteCredentialsFromInput(input({ databaseId: ' main ', trustCertificate: true }))).toMatchObject({ databaseId: 'main', tls: { trustCertificate: true } });
    expect(appwriteCredentialsFromInput(input({ databaseId: '' }))).not.toHaveProperty('databaseId');
  });

  it.each([
    [{ projectId: '' }, /project ID/],
    [{ projectId: '_shop' }, /not an Appwrite ID/],
    [{ projectId: 'a'.repeat(37) }, /not an Appwrite ID/],
    [{ projectId: 'shop/../x' }, /not an Appwrite ID/],
    [{ apiKey: '' }, /API key/],
    [{ apiKey: 'key with spaces' }, /not valid/],
    [{ apiKey: 'k'.repeat(5000) }, /not valid/],
    [{ databaseId: 'main?x=1' }, /database ID/],
    [{ caCertificate: 'not a pem' }, /PEM/],
  ])('refuses %p', (over, message) => {
    const err = (() => {
      try {
        appwriteCredentialsFromInput(input(over));
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(AppwriteCredentialsError);
    expect((err as Error).message).toMatch(message);
    expect((err as Error).message).not.toContain(KEY);
  });

  it('describes the project and the endpoint, never the key; the key is the one secret', () => {
    const c = appwriteCredentialsFromInput(input({ databaseId: 'main' }));
    expect(describeAppwriteCredentials(c)).toBe('shop-project@cloud.appwrite.io/main');
    expect(describeAppwriteCredentials(c)).not.toContain(KEY);
    expect(appwriteSecrets(c)).toEqual([KEY]);
  });

  it('survives the sealed form', () => {
    const c = appwriteCredentialsFromInput(input({ databaseId: 'main', caCertificate: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----' }));
    expect(deserializeAppwriteCredentials(serializeAppwriteCredentials(c))).toEqual(c);
    const trusted = appwriteCredentialsFromInput(input({ trustCertificate: true }));
    expect(deserializeAppwriteCredentials(serializeAppwriteCredentials(trusted))).toEqual(trusted);
  });
});

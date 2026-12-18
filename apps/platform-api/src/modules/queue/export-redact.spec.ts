import { redactSecrets } from './export-redact';

describe('export redaction', () => {
  it('blanks stored secrets of related rows and keeps ordinary fields', () => {
    const { value, redacted } = redactSecrets({
      name: 'demo',
      embeddingApiKey: 'sk-live',
      authConfig: {
        smtpHost: 'smtp.example.com',
        smtpPass: 'hunter2',
        resendApiKey: 're_1',
        sesSecretKey: 'ses',
        googleClientId: 'public-id',
        googleClientSecret: 'oauth-secret',
        tokenExpirySeconds: 1800,
        minPasswordLength: 6,
        senderEmail: 'a@b.c',
      },
      realtimeBindings: [{ kind: 'table', entity: 't' }],
    });
    expect(value.embeddingApiKey).toBeNull();
    expect(value.authConfig).toMatchObject({
      smtpHost: 'smtp.example.com',
      smtpPass: null,
      resendApiKey: null,
      sesSecretKey: null,
      googleClientId: 'public-id',
      googleClientSecret: null,
      tokenExpirySeconds: 1800,
      minPasswordLength: 6,
      senderEmail: 'a@b.c',
    });
    expect(value.realtimeBindings).toEqual([{ kind: 'table', entity: 't' }]);
    expect(redacted).toEqual(expect.arrayContaining(['embeddingApiKey', 'authConfig.smtpPass', 'authConfig.googleClientSecret']));
  });
  it('keeps empty secrets as they are', () => {
    expect(redactSecrets({ smtpPass: null, resendApiKey: '' }).redacted).toEqual([]);
  });
});

describe('auth config in an export (SEC-1218-29)', () => {
  it('redacts mail provider keys and OAuth client secrets', () => {
    const { value } = redactSecrets({ smtpHost: 'h', smtpPass: 'p', resendApiKey: 'k', sesSecretKey: 's', googleClientSecret: 'g', googleClientId: 'id' });
    expect(value).toMatchObject({ smtpHost: 'h', googleClientId: 'id', smtpPass: null, resendApiKey: null, sesSecretKey: null, googleClientSecret: null });
  });
});

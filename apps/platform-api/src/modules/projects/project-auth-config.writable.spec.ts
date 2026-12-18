import { BadRequestException } from '@nestjs/common';
import { assertWritableAuthConfig } from './project-auth-config.service';

describe('assertWritableAuthConfig (SEC-1218-6)', () => {
  it('accepts the settings the dashboard sends', () => {
    expect(() =>
      assertWritableAuthConfig({
        allowSignup: false,
        requireEmailVerify: true,
        minPasswordLength: 10,
        tokenExpirySeconds: 1800,
        emailProvider: null,
        smtpHost: 'smtp.example.com',
        redirectUrls: ['https://app.example.com'],
        passkeyEnabled: true,
        verifyEmailBody: 'Hi {{ .Email }}',
      }),
    ).not.toThrow();
  });

  it('refuses a nested write on the project relation', () => {
    expect(() =>
      assertWritableAuthConfig({ project: { update: { keycloakRealm: 'master' } } }),
    ).toThrow(BadRequestException);
  });

  it('refuses the relation even as a plain value, and the keys and timestamps', () => {
    for (const k of ['project', 'id', 'projectId', 'createdAt', 'updatedAt', 'notAColumn', '__proto__x']) {
      expect(() => assertWritableAuthConfig({ [k]: 'x' })).toThrow(BadRequestException);
    }
  });

  it('refuses operator objects on a real column', () => {
    expect(() => assertWritableAuthConfig({ redirectUrls: { set: ['https://x'] } })).toThrow(BadRequestException);
    expect(() => assertWritableAuthConfig({ smtpHost: { set: 'x' } })).toThrow(BadRequestException);
    expect(() => assertWritableAuthConfig({ redirectUrls: [{ a: 1 }] })).toThrow(BadRequestException);
  });
});

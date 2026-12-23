jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('./project-sdk-auth.service', () => ({ ProjectSdkAuthService: class {} }));
jest.mock('./project-mfa.service', () => ({ ProjectMfaService: class {} }));
jest.mock('./project-anonymous-auth.service', () => ({ ProjectAnonymousAuthService: class {} }));

import { ForbiddenException } from '@nestjs/common';
import { ProjectSdkAuthController } from './project-sdk-auth.controller';

/** #242: an anonymous session must not be able to enroll a second factor. */
const actor = (claims: Record<string, unknown>) =>
  (ProjectSdkAuthController.prototype as any).mfaActor.call({}, { jwtClaims: claims });

describe('mfaActor', () => {
  it('refuses anonymous sessions (boolean or string claim)', () => {
    expect(() => actor({ sub: 'u1', is_anonymous: true })).toThrow(ForbiddenException);
    expect(() => actor({ sub: 'u1', is_anonymous: 'true' })).toThrow(ForbiddenException);
  });

  it('keeps working for a normal user', () => {
    expect(actor({ sub: 'u1', email: 'a@b.co' })).toEqual({ userId: 'u1', email: 'a@b.co' });
    expect(actor({ sub: 'u1', is_anonymous: false })).toEqual({ userId: 'u1', email: undefined });
  });
});

describe('POST mfa/verify-enrollment (#561)', () => {
  const run = async (body: Record<string, unknown>, claims: Record<string, unknown> = { sub: 'u1', sid: 'sid-own' }) => {
    const confirmMfaEnrollment = jest.fn(async () => ({ enabled: true }));
    const controller = new ProjectSdkAuthController({ confirmMfaEnrollment } as any, {} as any, {} as any, {} as any);
    await controller.verifyMfaEnrollment({ apiKeyPayload: { projectId: 'p1', jwtClaims: claims } } as any, body as any);
    return confirmMfaEnrollment.mock.calls[0] as unknown[];
  };

  it('passes the calling session so it survives, and ends the others by default', async () => {
    const [, who, code, opts] = await run({ code: '123456' });
    expect(who).toEqual({ userId: 'u1', email: undefined, sid: 'sid-own' });
    expect(code).toBe('123456');
    expect(opts).toEqual({ signOutOtherSessions: true });
  });

  it('keeps the other sessions only when asked', async () => {
    const [, , , opts] = await run({ code: '123456', signOutOtherSessions: false });
    expect(opts).toEqual({ signOutOtherSessions: false });
  });

  it('a sign-in enrollment challenge carries no session of its own', async () => {
    const [, who] = await run({ code: '123456', challengeId: 'c1' }, {});
    expect(who).toEqual({ challengeId: 'c1' });
  });
});

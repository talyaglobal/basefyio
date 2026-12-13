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

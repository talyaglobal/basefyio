import { BadRequestException } from '@nestjs/common';
import { ProjectSdkAuthService } from './project-sdk-auth.service';
import { ProjectAnonymousAuthService } from './project-anonymous-auth.service';
import { classifyKeycloakUserError, validateSignupInput } from './project-signup-validation';

/**
 * #565: a first name with HTML or a link ("<b>x</b>", "Visit https://evil.example.com") made the
 * realm's user profile refuse the user, and sign-up answered 500 "Could not create the user right
 * now". The refusal stays; it is now a 400 naming the field and the rule.
 */

const fieldOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(BadRequestException);
    return ((err as BadRequestException).getResponse() as any)?.details?.field;
  }
  return undefined;
};

describe('validateSignupInput names (#565)', () => {
  const base = { email: 'ada@example.com', password: 'secret12' };

  it.each([
    ['firstName', '<b>x</b>'],
    ['firstName', 'Visit https://evil.example.com'],
    ['lastName', '<a href="x">y</a>'],
    ['lastName', 'Smith; DROP'],
    ['firstName', 'tab\tname'],
  ])('refuses %s %j with a 400 naming it', (field, value) => {
    expect(fieldOf(() => validateSignupInput({ ...base, [field]: value }))).toBe(field);
    try {
      validateSignupInput({ ...base, [field]: value });
    } catch (err) {
      expect(((err as BadRequestException).getResponse() as any).message).toMatch(new RegExp(`^${field} must not contain HTML, links`));
    }
  });

  it.each(['Ada', "O'Neil", 'José-María', 'Jean Luc', 'Ng.', '李', 'Anne-Marie de la Tour'])('accepts %j', (name) => {
    expect(validateSignupInput({ ...base, firstName: name, lastName: name })).toMatchObject({ firstName: name, lastName: name });
  });
});

describe('Keycloak user-profile refusals (#565)', () => {
  const kcError = (data: unknown) => Object.assign(new Error('Network response was not OK.'), { response: { status: 400 }, responseData: data });

  it('maps a refused name to a 400 naming the field', () => {
    expect(
      classifyKeycloakUserError(
        kcError({ field: 'firstName', errorMessage: 'error-person-name-invalid-character', params: ['firstName', '<b>x</b>'] }),
        { password: 'secret12', passwordPolicy: '' },
      ),
    ).toMatchObject({ status: 400, code: 'validation_failed', field: 'firstName' });
    expect(
      classifyKeycloakUserError(
        kcError({ errors: [{ field: 'lastName', errorMessage: 'error-person-name-invalid-character', params: [] }] }),
      ),
    ).toMatchObject({ status: 400, field: 'lastName' });
  });

  it('sign-up answers 400, not 500, when the realm refuses a name the local check let through', async () => {
    const svc: any = Object.create(ProjectSdkAuthService.prototype);
    Object.assign(svc, {
      keycloak: {
        findUserInRealm: jest.fn(async () => null),
        createProjectUser: jest.fn(async () => {
          throw kcError({ field: 'lastName', errorMessage: 'error-person-name-invalid-character', params: [] });
        }),
        getRealmPolicies: jest.fn(async () => ({ passwordPolicy: '' })),
      },
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
      authConfig: { getOrCreate: jest.fn(async () => ({ allowSignup: true, minPasswordLength: 6, requireEmailVerify: false })) },
    });
    svc.getProject = jest.fn(async () => ({ id: 'p1', keycloakRealm: 'kb-p1' }));
    const p = svc.signup('p1', { email: 'ada@example.com', password: 'secret12', lastName: 'Lovelace' });
    await expect(p).rejects.toBeInstanceOf(BadRequestException);
    await expect(p).rejects.toMatchObject({ response: { details: { field: 'lastName' } } });
  });
});

describe('anonymous upgrade names (#565)', () => {
  it('refuses a name with a link before touching the realm', async () => {
    const svc: any = Object.create(ProjectAnonymousAuthService.prototype);
    const keycloak = { findUserInRealm: jest.fn(async () => null), convertAnonymousUser: jest.fn() };
    Object.assign(svc, {
      keycloak,
      sdkAuth: { getProject: jest.fn(async () => ({ id: 'p1', keycloakRealm: 'kb-p1' })) },
      authConfig: { getOrCreate: jest.fn(async () => ({ minPasswordLength: 6, requireEmailVerify: false })) },
      logger: { log: jest.fn(), warn: jest.fn() },
    });
    const claims = { sub: 'u1', is_anonymous: true };
    jest.spyOn(ProjectAnonymousAuthService, 'isAnonymousClaims').mockReturnValue(true);
    await expect(
      svc.upgradeAnonymous('p1', claims, { email: 'ada@example.com', password: 'secret12', firstName: 'see https://x.example' }),
    ).rejects.toThrow(/^firstName must not contain HTML, links/);
    expect(keycloak.convertAnonymousUser).not.toHaveBeenCalled();
  });
});

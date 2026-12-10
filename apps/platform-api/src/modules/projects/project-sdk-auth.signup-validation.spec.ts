import { BadRequestException, ConflictException, HttpException, UnauthorizedException } from '@nestjs/common';
import { ProjectSdkAuthService } from './project-sdk-auth.service';
import { classifyKeycloakUserError, validateSignupInput } from './project-signup-validation';

/**
 * #332: malformed sign-up bodies answered 500, and a body without an email
 * answered 409 "Email already registered". #319: a password the realm policy
 * refused answered 500 "Failed to create user: Network response was not OK.",
 * and a locked account's correct password answered a plain 401.
 */

function build() {
  const keycloak = {
    findUserInRealm: jest.fn().mockResolvedValue(null),
    createProjectUser: jest.fn().mockResolvedValue('u1'),
    setEmailVerified: jest.fn().mockResolvedValue(undefined),
    getRealmPolicies: jest.fn().mockResolvedValue({
      bruteForceProtected: true,
      failureFactor: 3,
      waitIncrementSeconds: 60,
      maxFailureWaitSeconds: 900,
    }),
    isUserLockedOut: jest.fn().mockResolvedValue(false),
  };
  const counters = new Map<string, number>();
  const redis = {
    incr: jest.fn(async (k: string) => {
      counters.set(k, (counters.get(k) ?? 0) + 1);
      return counters.get(k)!;
    }),
    expire: jest.fn().mockResolvedValue(undefined),
    del: jest.fn(async (k: string) => void counters.delete(k)),
  };
  const svc = Object.create(ProjectSdkAuthService.prototype) as any;
  Object.assign(svc, {
    keycloak,
    redis,
    logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    authConfig: {
      getOrCreate: jest.fn().mockResolvedValue({ allowSignup: true, minPasswordLength: 6, requireEmailVerify: false }),
    },
  });
  svc.getProject = jest.fn().mockResolvedValue({ id: 'p1', keycloakRealm: 'bf-p1' });
  svc.authenticateInRealm = jest.fn().mockResolvedValue({ accessToken: 'a.b.c', refreshToken: 'r' });
  return { svc: svc as ProjectSdkAuthService, keycloak, redis };
}

describe('validateSignupInput (#332)', () => {
  it.each([
    [undefined, 'body'],
    [[], 'body'],
    [{}, 'email'],
    [{ email: '' }, 'email'],
    [{ email: '   ', password: 'x' }, 'email'],
    [{ password: 'Abcdefgh1!' }, 'email'],
    [{ email: 123, password: 'x' }, 'email'],
    [{ email: 'notanemail', password: 'x' }, 'email'],
    [{ email: `${'a'.repeat(300)}@example.com`, password: 'x' }, 'email'],
    [{ email: 'a@example.com' }, 'password'],
    [{ email: 'a@example.com', password: 42 }, 'password'],
    [{ email: 'a@example.com', password: 'x', firstName: 7 }, 'firstName'],
  ])('%j is a 400 naming %s', (body, field) => {
    try {
      validateSignupInput(body);
      throw new Error('accepted');
    } catch (e) {
      expect(e).toBeInstanceOf(BadRequestException);
      expect((e as BadRequestException).getResponse()).toMatchObject({ code: 'validation_failed', details: { field } });
    }
  });

  it('trims the email and keeps the rest', () => {
    expect(validateSignupInput({ email: ' a@example.com ', password: 'p', firstName: 'A' })).toEqual({
      email: 'a@example.com',
      password: 'p',
      firstName: 'A',
    });
  });
});

describe('classifyKeycloakUserError (#319)', () => {
  const kc = (data: Record<string, unknown>, status = 400) =>
    Object.assign(new Error('Network response was not OK.'), { response: { status }, responseData: data });

  it.each([
    [{ error: 'invalidPasswordMinDigitsMessage', error_description: 'Invalid password: must contain at least 1 numerical digits.' }, 'Password must contain at least 1 digit'],
    [{ errorMessage: 'invalidPasswordMinSpecialCharsMessage', params: ['2'] }, 'Password must contain at least 2 special characters'],
    [{ error: 'invalidPasswordMinUpperCaseCharsMessage' }, 'Password must contain at least 1 uppercase letter'],
    [{ error: 'invalidPasswordMinLengthMessage', params: ['12'] }, 'Password must be at least 12 characters'],
  ])('%j → 400 weak_password "%s"', (data, message) => {
    expect(classifyKeycloakUserError(kc(data))).toEqual({ status: 400, code: 'weak_password', message });
  });

  it('409 is a conflict; anything else is not the caller', () => {
    expect(classifyKeycloakUserError(kc({ errorMessage: 'User exists with same username' }, 409))?.status).toBe(409);
    expect(classifyKeycloakUserError(new Error('ECONNREFUSED'))).toBeNull();
  });
});

describe('classifyKeycloakUserError: refusal that names no rule (#319)', () => {
  const refused = { response: { status: 400 }, responseData: { errorMessage: 'Password policy not met' } };
  const passwordPolicy = 'length(12) and upperCase(1) and digits(1) and specialChars(1)';

  it.each([
    ['Abcdefgh!jkl', 'Password must contain at least 1 digit'],
    ['Abcdefgh1jkl', 'Password must contain at least 1 special character'],
    ['abcdefgh1!kl', 'Password must contain at least 1 uppercase letter'],
  ])('names the rule %s misses', (password, message) => {
    expect(classifyKeycloakUserError(refused, { password, passwordPolicy })).toEqual({
      status: 400,
      code: 'weak_password',
      message,
    });
  });

  it('stays a weak_password when the rule cannot be told', () => {
    expect(classifyKeycloakUserError(refused)?.code).toBe('weak_password');
  });

  it('does not blame the password for an unrelated 400', () => {
    const other = { response: { status: 400 }, responseData: { errorMessage: 'Could not create user' } };
    expect(classifyKeycloakUserError(other, { password: 'Abcdefgh1!kl', passwordPolicy })).toBeNull();
  });
});

describe('ProjectSdkAuthService.signup', () => {
  it('never searches the realm for a missing email (that answered 409)', async () => {
    const { svc, keycloak } = build();
    await expect(svc.signup('p1', {} as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(keycloak.findUserInRealm).not.toHaveBeenCalled();
  });

  it('a password the realm policy refuses is a 400 naming the rule, not a 500', async () => {
    const { svc, keycloak } = build();
    keycloak.createProjectUser.mockRejectedValueOnce(
      Object.assign(new Error('Network response was not OK.'), {
        response: { status: 400 },
        responseData: { error: 'invalidPasswordMinDigitsMessage' },
      }),
    );
    const err = await svc.signup('p1', { email: 'a@example.com', password: 'Abcdefgh!jkl' }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({ code: 'weak_password', message: 'Password must contain at least 1 digit' });
  });

  it('an unexpected Keycloak failure is a 500 without Keycloak text', async () => {
    const { svc, keycloak } = build();
    keycloak.createProjectUser.mockRejectedValueOnce(new Error('Network response was not OK.'));
    const err = await svc.signup('p1', { email: 'a@example.com', password: 'Abcdefgh1!' }).catch((e) => e);
    expect(err.getStatus()).toBe(500);
    expect(err.message).not.toMatch(/Network response/);
  });

  it('an existing user is still 409', async () => {
    const { svc, keycloak } = build();
    keycloak.findUserInRealm.mockResolvedValueOnce({ id: 'x' });
    await expect(svc.signup('p1', { email: 'a@example.com', password: 'Abcdefgh1!' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe('ProjectSdkAuthService.signin lockout (#319)', () => {
  const wrong = () => new UnauthorizedException('Invalid email or password');

  it('a locked account answers 429 with a retry time instead of "invalid password"', async () => {
    const { svc, keycloak } = build();
    (svc as any).authenticateInRealm.mockRejectedValue(wrong());
    (svc as any).importedPasswords = { adoptOnSignIn: jest.fn().mockResolvedValue(false) };
    keycloak.findUserInRealm.mockResolvedValue({ id: 'u1' });
    keycloak.isUserLockedOut.mockResolvedValue(true);
    const err = await svc.signin('p1', 'a@example.com', 'right').catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
    expect(err.getResponse()).toMatchObject({ code: 'too_many_attempts', details: { retryAfterSeconds: 60 } });
  });

  it('an unlocked account keeps the plain 401', async () => {
    const { svc, keycloak } = build();
    (svc as any).authenticateInRealm.mockRejectedValue(wrong());
    (svc as any).importedPasswords = { adoptOnSignIn: jest.fn().mockResolvedValue(false) };
    keycloak.findUserInRealm.mockResolvedValue({ id: 'u1' });
    await expect(svc.signin('p1', 'a@example.com', 'bad')).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('an address without an account is answered the same way after as many failures (no enumeration)', async () => {
    const { svc } = build();
    (svc as any).authenticateInRealm.mockRejectedValue(wrong());
    (svc as any).importedPasswords = { adoptOnSignIn: jest.fn().mockResolvedValue(false) };
    for (let i = 0; i < 2; i++) {
      await expect(svc.signin('p1', 'ghost@example.com', 'x')).rejects.toBeInstanceOf(UnauthorizedException);
    }
    const err = await svc.signin('p1', 'ghost@example.com', 'x').catch((e) => e);
    expect(err.getStatus()).toBe(429);
  });

  it('Keycloak unavailable during the check: the plain 401 stays', async () => {
    const { svc, keycloak } = build();
    (svc as any).authenticateInRealm.mockRejectedValue(wrong());
    (svc as any).importedPasswords = { adoptOnSignIn: jest.fn().mockResolvedValue(false) };
    keycloak.getRealmPolicies.mockRejectedValue(new Error('down'));
    await expect(svc.signin('p1', 'a@example.com', 'x')).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

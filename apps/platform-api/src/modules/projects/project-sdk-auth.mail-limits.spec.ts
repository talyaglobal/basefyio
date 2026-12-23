import { BadRequestException, HttpException } from '@nestjs/common';
import { ProjectSdkAuthService } from './project-sdk-auth.service';
import { SupabaseAuthCompatService } from './supabase-auth-compat.service';

/**
 * #563: forgot-password and magic-link mailed an address as often as anyone asked (QA: six reset
 * mails in eight seconds). Like verify-email/resend they now allow three per address and twenty
 * per client IP in an hour, counted whether or not the address has an account, and the GoTrue
 * routes that send the same mails share the counters.
 */

function build() {
  const store = new Map<string, number>();
  const redis = {
    hit: jest.fn(async (k: string, _windowSeconds: number) => {
      store.set(k, (store.get(k) ?? 0) + 1);
      return store.get(k)!;
    }),
    expire: jest.fn(async () => undefined),
    get: jest.fn(async () => null),
    set: jest.fn(async () => undefined),
  };
  const keycloak = {
    findUserInRealm: jest.fn(async (_realm: string, email: string) =>
      email.toLowerCase() === 'ada@example.com' ? { id: 'u1', email: 'ada@example.com', emailVerified: true } : null,
    ),
    isAnonymousUser: jest.fn(() => false),
  };
  const svc: any = Object.create(ProjectSdkAuthService.prototype);
  Object.assign(svc, {
    redis,
    keycloak,
    logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    config: { get: (k: string) => (k === 'publicApiUrl' ? 'https://api.example.com' : undefined) },
  });
  svc.getProject = jest.fn(async () => ({ id: 'p1', name: 'P', keycloakRealm: 'kb-p1', anonKey: 'anon' }));
  svc.sendEmail = jest.fn(async () => undefined);
  return { svc, keycloak, redis };
}

const RESET_ANSWER = { message: 'If an account exists, a reset code has been sent' };
const MAGIC_ANSWER = { message: 'If an account exists, a magic link has been sent' };

describe.each([
  ['forgotPassword', RESET_ANSWER],
  ['sendMagicLink', MAGIC_ANSWER],
] as const)('%s limits (#563)', (method, answer) => {
  const call = (svc: any, email: unknown, ip?: string) => svc[method]('p1', email, ip);

  it('mails a known address three times in an hour, then answers 429', async () => {
    const { svc } = build();
    for (let i = 0; i < 3; i++) await expect(call(svc, 'ada@example.com', '1.1.1.1')).resolves.toEqual(answer);
    expect(svc.sendEmail).toHaveBeenCalledTimes(3);
    const fourth = call(svc, 'ada@example.com', '1.1.1.1');
    await expect(fourth).rejects.toBeInstanceOf(HttpException);
    await expect(fourth).rejects.toMatchObject({ status: 429 });
    expect(svc.sendEmail).toHaveBeenCalledTimes(3);
  });

  it('limits an unknown address the same way, so a 429 reveals no account', async () => {
    const { svc } = build();
    for (let i = 0; i < 3; i++) await expect(call(svc, 'nobody@example.com')).resolves.toEqual(answer);
    await expect(call(svc, 'nobody@example.com')).rejects.toMatchObject({ status: 429 });
  });

  it('counts the address normalised (case and spaces)', async () => {
    const { svc } = build();
    await call(svc, 'ada@example.com');
    await call(svc, ' ADA@example.com');
    await call(svc, 'Ada@Example.com ');
    await expect(call(svc, 'ada@EXAMPLE.com')).rejects.toMatchObject({ status: 429 });
  });

  it('limits one client IP across addresses', async () => {
    const { svc } = build();
    for (let i = 0; i < 20; i++) await call(svc, `u${i}@example.com`, '9.9.9.9');
    await expect(call(svc, 'u99@example.com', '9.9.9.9')).rejects.toMatchObject({ status: 429 });
    await expect(call(svc, 'u99@example.com', '8.8.8.8')).resolves.toEqual(answer);
  });

  it('refuses a missing address with 400', async () => {
    const { svc } = build();
    await expect(call(svc, undefined)).rejects.toBeInstanceOf(BadRequestException);
    await expect(call(svc, '  ')).rejects.toBeInstanceOf(BadRequestException);
    await expect(call(svc, 42)).rejects.toBeInstanceOf(BadRequestException);
  });
});

it('keeps separate budgets for reset and sign-in mails', async () => {
  const { svc } = build();
  for (let i = 0; i < 3; i++) await svc.forgotPassword('p1', 'ada@example.com');
  await expect(svc.sendMagicLink('p1', 'ada@example.com')).resolves.toEqual(MAGIC_ANSWER);
});

describe('GoTrue routes share the limits (#563)', () => {
  function compat() {
    const { svc: sdkAuth, keycloak } = build();
    const c: any = Object.create(SupabaseAuthCompatService.prototype);
    Object.assign(c, {
      sdkAuth,
      keycloak,
      logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });
    c.issueLink = jest.fn(async () => ({ token: 't', tokenHash: 'h' }));
    c.resolveRedirect = jest.fn(async () => undefined);
    c.sendLinkMail = jest.fn();
    return { c, sdkAuth };
  }

  it('recover answers 429 over_email_send_rate_limit after the SDK route used the budget', async () => {
    const { c, sdkAuth } = compat();
    for (let i = 0; i < 3; i++) await sdkAuth.forgotPassword('p1', 'ada@example.com');
    const p = c.recover('p1', { email: 'ada@example.com' });
    await expect(p).rejects.toMatchObject({ status: 429, code: 'over_email_send_rate_limit' });
    expect(c.sendLinkMail).not.toHaveBeenCalled();
  });

  it('otp and resend (signup) are limited per address too', async () => {
    const { c } = compat();
    for (let i = 0; i < 3; i++) await c.sendOtp('p1', { email: 'ada@example.com' });
    await expect(c.sendOtp('p1', { email: 'ada@example.com' })).rejects.toMatchObject({ status: 429 });
    for (let i = 0; i < 3; i++) await c.resend('p1', { type: 'signup', email: 'nobody@example.com' });
    await expect(c.resend('p1', { type: 'signup', email: 'nobody@example.com' })).rejects.toMatchObject({ status: 429 });
  });
});

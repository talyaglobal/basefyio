/**
 * The refusals the sign-in pages show, as the client gets them: the status and the sentence are the
 * ones from before the codes existed, and each has its code and details.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import 'reflect-metadata';
import { ExecutionContext, Type } from '@nestjs/common';
import { ThrottlerException } from '@nestjs/throttler';
import { of } from 'rxjs';
import { PASSWORD_RULES } from '../../common/errors/auth-errors';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { ProxyThrottlerGuard } from '../../common/guards/proxy-throttler.guard';
import { RateLimitGuard } from '../../common/guards/rate-limit.guard';
import { CodedValidationPipe } from '../../common/pipes/coded-validation.pipe';
import { AnnouncementMailController } from '../announcement-mail/announcement-mail.controller';
import { PostgrestCompatFilter } from '../projects/postgrest/compat.filter';
import { GoTrueExceptionFilter } from '../projects/supabase-auth-compat.filter';
import { SupabaseStorageExceptionFilter } from '../storage-facade/storage-facade.errors';
import { AuthService } from './auth.service';
import { ChangePasswordDto } from './dto/change-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { SignupDto } from './dto/signup.dto';

const EMAIL = 'ada@example.test';
const PASSWORD = 'Passw0rd!x';
const EXISTS = 'An account with this email already exists. Sign in with your password, or with Google or GitHub if you signed up that way.';

interface Answer {
  status: number;
  message: string | string[];
  code?: string;
  details?: unknown;
  retryAfter?: string;
}

/** What `AllExceptionsFilter` sends for the error `run` ends with. */
async function answer(run: () => unknown): Promise<Answer> {
  let error: unknown;
  try {
    await run();
  } catch (e) {
    error = e;
  }
  if (!error) throw new Error('nothing was refused');
  let sent: any;
  const headers: Record<string, string> = {};
  const res = { setHeader: (k: string, v: string) => void (headers[k] = v), status: (status: number) => ({ json: (b: any) => void (sent = { ...b, status }) }) };
  new AllExceptionsFilter().catch(error, { switchToHttp: () => ({ getResponse: () => res }) } as any);
  const { status, message, code, details } = sent;
  return {
    status,
    message,
    ...(code ? { code } : {}),
    ...(details ? { details } : {}),
    ...(headers['Retry-After'] ? { retryAfter: headers['Retry-After'] } : {}),
  };
}

function build(o: { user?: any; security?: any; method?: string; enabled?: boolean; reset?: any; keycloakUser?: any; store?: Record<string, string>; hits?: number; ttl?: number } = {}) {
  const store = new Map(Object.entries(o.store ?? {}));
  const redis = {
    get: async (k: string) => store.get(k) ?? null,
    getdel: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => void store.set(k, v),
    del: async (k: string) => void store.delete(k),
    hit: async () => 1,
    getClient: () => ({ eval: async () => o.hits ?? 1, ttl: async () => o.ttl ?? -2, set: async () => 'OK', del: async () => 1 }),
  };
  const security = { consecutiveFailed: 0, failedAttempts: 0, lockedUntil: null, ...o.security };
  const prisma = {
    user: { findFirst: async () => o.user ?? null, findUnique: async () => o.user ?? null },
    loginSecurityState: {
      // Counts a failure when it is asked to.
      upsert: async ({ update }: any) =>
        update.failedAttempts ? { ...security, failedAttempts: security.failedAttempts + 1, consecutiveFailed: security.consecutiveFailed + 1 } : security,
      findUnique: async () => security,
      update: async () => security,
      updateMany: async () => ({ count: 0 }),
    },
    passwordResetToken: { findUnique: async () => o.reset ?? null },
  };
  const keycloak = {
    findPlatformUserByEmail: async () => o.keycloakUser ?? null,
    findUserByEmailInRealm: async () => null,
    getPlatformUserEnabledById: async () => o.enabled ?? true,
    getPlatformUserSignInMethodsById: async () => ({ signOnMethod: o.method ?? 'local', hasPasswordAuth: true }),
    getPlatformUserForcePasswordChangeById: async () => false,
  };
  const http = {
    post: () => {
      throw { response: { status: 401, data: { error: 'invalid_grant' } } };
    },
    get: () => of({ data: {} }),
  };
  const config = { get: (k: string) => (k === 'keycloak.url' ? 'http://kc' : k === 'keycloak.adminClientId' ? 'cli' : undefined) };
  const email = { sendSignupVerifyEmail: async () => undefined };
  return new (AuthService as any)(config, http, keycloak, prisma, email, {}, redis, {}) as AuthService;
}

const user = { id: 'u1', email: EMAIL, teamMembers: [] };
const signup = (password = PASSWORD) => ({ email: EMAIL, password, acceptedTerms: true });
const pending = (data: object) => ({ [`platform_signup_otp:${EMAIL}`]: '123456', [`platform_signup_data:${EMAIL}`]: JSON.stringify({ ...signup(), ...data }) });
const validReset = { id: 'r1', email: EMAIL, realm: null, usedAt: null, expiresAt: new Date(Date.now() + 60_000) };

const cases: Array<[string, () => unknown, Answer]> = [
  // POST /auth/login
  ['wrong password', () => build({ user }).login(EMAIL, 'x'), { status: 401, message: 'Invalid credentials', code: 'INVALID_CREDENTIALS' }],
  ['unknown address: the same answer', () => build().login(EMAIL, 'x'), { status: 401, message: 'Invalid credentials', code: 'INVALID_CREDENTIALS' }],
  [
    'locked before',
    () => build({ user, security: { lockedUntil: new Date(Date.now() + 60_000) } }).login(EMAIL, 'x'),
    { status: 401, message: 'Account is locked after too many failed attempts', code: 'ACCOUNT_LOCKED', details: { maxAttempts: 10 } },
  ],
  [
    'locked by this attempt',
    () => build({ user, security: { failedAttempts: 9 } }).login(EMAIL, 'x'),
    { status: 401, message: 'Account is locked after 10 failed attempts', code: 'ACCOUNT_LOCKED', details: { maxAttempts: 10 } },
  ],
  ['inactive', () => build({ user, enabled: false }).login(EMAIL, 'x'), { status: 401, message: 'ACCOUNT_INACTIVE', code: 'ACCOUNT_INACTIVE' }],
  ...(['google', 'github'] as const).map((p): [string, () => unknown, Answer] => [
    `${p} account`,
    () => build({ user, method: p }).login(EMAIL, 'x'),
    { status: 401, message: `SOCIAL_LOGIN_ONLY:${p.toUpperCase()}`, code: 'SOCIAL_LOGIN_ONLY', details: { provider: p.toUpperCase() } },
  ]),
  [
    'wrong captcha answer',
    () =>
      build({
        user,
        security: { consecutiveFailed: 5, captchaQuestion: '1 + 1 = ?', captchaAnswer: '2', captchaExpiresAt: new Date(Date.now() + 60_000) },
      }).login(EMAIL, 'x', undefined, '3'),
    { status: 401, message: 'Invalid captcha answer', code: 'CAPTCHA_INVALID' },
  ],
  // POST /auth/signup
  ['address taken', () => build({ user }).initiateSignup(signup()), { status: 409, message: EXISTS, code: 'ACCOUNT_EXISTS' }],
  [
    'second code within a minute',
    () => build({ store: { [`platform_signup_rate:${EMAIL}`]: '1' } }).initiateSignup(signup()),
    { status: 400, message: 'Please wait before requesting a new code', code: 'SIGNUP_CODE_TOO_SOON' },
  ],
  ...(
    [
      ['Aa1!', 'Password must be at least 8 characters long', { rule: 'min_length', minLength: 8 }],
      ['passw0rd!x', 'Password must include at least one uppercase letter', { rule: 'uppercase' }],
      ['PASSW0RD!X', 'Password must include at least one lowercase letter', { rule: 'lowercase' }],
      ['Password!x', 'Password must include at least one number', { rule: 'number' }],
      ['Passw0rdxx', 'Password must include at least one punctuation character', { rule: 'punctuation' }],
    ] as const
  ).map(([password, message, details]): [string, () => unknown, Answer] => [
    `password without ${details.rule}`,
    () => build().initiateSignup(signup(password)),
    { status: 400, message, code: 'PASSWORD_TOO_WEAK', details },
  ]),
  // POST /auth/signup/verify-otp and resend-otp
  [
    'no code',
    () => build().verifySignupOtp(EMAIL, '123456'),
    { status: 400, message: 'Verification code expired or not found. Please sign up again.', code: 'SIGNUP_CODE_EXPIRED' },
  ],
  [
    'no pending data',
    () => build({ store: { [`platform_signup_otp:${EMAIL}`]: '123456' } }).verifySignupOtp(EMAIL, '123456'),
    { status: 400, message: 'Signup session expired. Please sign up again.', code: 'SIGNUP_SESSION_EXPIRED' },
  ],
  [
    'another password than the pending one',
    () => build({ store: pending({}) }).verifySignupOtp(EMAIL, '123456', 'Other!Passw0rd'),
    { status: 400, message: 'This code belongs to a different sign-up request for this address. Please sign up again.', code: 'SIGNUP_REQUEST_REPLACED' },
  ],
  [
    'contested, no password sent',
    () => build({ store: pending({ contested: true }) }).verifySignupOtp(EMAIL, '123456'),
    { status: 400, message: 'This sign-up request was replaced. Reload the page and sign up again.', code: 'SIGNUP_RELOAD_REQUIRED' },
  ],
  ['nothing to resend', () => build().resendSignupOtp(EMAIL), { status: 400, message: 'No pending signup found. Please sign up again.', code: 'SIGNUP_NOT_FOUND' }],
  [
    'resend within a minute',
    () => build({ store: { ...pending({}), [`platform_signup_rate:${EMAIL}`]: '1' } }).resendSignupOtp(EMAIL),
    { status: 400, message: 'Please wait before requesting a new code', code: 'SIGNUP_CODE_TOO_SOON' },
  ],
  // POST /auth/reset-password
  ['dead link', () => build().resetPassword('t', PASSWORD), { status: 400, message: 'Invalid or expired reset link. Please request a new one.', code: 'RESET_LINK_INVALID' }],
  [
    'used link: the same answer',
    () => build({ reset: { ...validReset, usedAt: new Date() } }).resetPassword('t', PASSWORD),
    { status: 400, message: 'Invalid or expired reset link. Please request a new one.', code: 'RESET_LINK_INVALID' },
  ],
  ['account gone', () => build({ reset: validReset }).resetPassword('t', PASSWORD), { status: 400, message: 'User account not found.', code: 'USER_ACCOUNT_NOT_FOUND' }],
  [
    'account gone in a realm',
    () => build({ reset: { ...validReset, realm: 'r' } }).resetPassword('t', PASSWORD),
    { status: 400, message: 'User account not found.', code: 'USER_ACCOUNT_NOT_FOUND' },
  ],
  [
    'reset of a GitHub account',
    () => build({ reset: validReset, keycloakUser: { id: 'u1' }, method: 'github' }).resetPassword('t', PASSWORD),
    { status: 400, message: 'SOCIAL_PASSWORD_DISABLED:GITHUB', code: 'SOCIAL_PASSWORD_DISABLED', details: { provider: 'GITHUB' } },
  ],
  // POST /auth/complete-forced-password-change
  [
    'nothing to change',
    () => build({ user }).completeForcedPasswordChange('u1', PASSWORD),
    { status: 400, message: 'Forced password change is not required for this account', code: 'PASSWORD_CHANGE_NOT_REQUIRED' },
  ],
  // The CLI
  ['no CLI session', () => build().getCliStatePort('s'), { status: 404, message: 'CLI session not found or expired', code: 'CLI_SESSION_EXPIRED' }],
  ['no CLI session to allow', () => build().authorizeCliAccess('s', 'a', 'r'), { status: 404, message: 'CLI session not found or expired', code: 'CLI_SESSION_EXPIRED' }],
];

describe('refusals of the sign-in pages', () => {
  it.each(cases)('%s', async (_name, run, expected) => {
    expect(await answer(run)).toEqual(expected);
  });
});

describe('rate limits: one code, the seconds when they are known', () => {
  const ctx = { getHandler: () => undefined, switchToHttp: () => ({ getRequest: () => ({ ip: '1.2.3.4', route: { path: '/x' } }) }) } as unknown as ExecutionContext;
  const guard = (ttl: () => Promise<number>) =>
    new RateLimitGuard({ get: () => ({ maxRequests: 1, windowSeconds: 60 }) } as any, { getClient: () => ({ eval: async () => 2, ttl }) } as any);
  const message = 'Too many requests. Please try again later.';

  it('per route', async () => {
    expect(await answer(() => guard(async () => 41).canActivate(ctx))).toEqual({
      status: 429, message, code: 'RATE_LIMITED', details: { retryAfterSeconds: 41 }, retryAfter: '41',
    });
    expect(await answer(() => guard(async () => -1).canActivate(ctx))).toEqual({ status: 429, message, code: 'RATE_LIMITED' });
    expect(await answer(() => guard(() => Promise.reject(new Error('down'))).canActivate(ctx))).toEqual({ status: 429, message, code: 'RATE_LIMITED' });
  });

  const throttled = () => (ProxyThrottlerGuard.prototype as any).throwThrottlingException(ctx, { timeToBlockExpire: 12 });
  it('global', async () => {
    expect(await answer(throttled)).toEqual({
      status: 429, message: 'ThrottlerException: Too Many Requests', code: 'RATE_LIMITED', details: { retryAfterSeconds: 12 }, retryAfter: '12',
    });
  });

  it('leaves the PostgREST-compatible API as it was', async () => {
    const error = await throttled().catch((e: unknown) => e);
    const { status, body } = (new PostgrestCompatFilter() as any).render(error);
    expect({ status, message: body.message }).toEqual({ status: 429, message: 'ThrottlerException: Too Many Requests' });
    expect(body.code).not.toBe('RATE_LIMITED');
  });

  it('leaves the auth-compatible API and the storage API as they were', async () => {
    const reply = (filter: { catch(e: unknown, host: any): void }, error: unknown) => {
      let sent: any;
      const res: any = { headersSent: false, setHeader: () => undefined, type: () => res, send: (b: any) => void (sent.body = b), json: (b: any) => void (sent.body = b) };
      res.status = (status: number) => ((sent = { status }), res);
      filter.catch(error, { switchToHttp: () => ({ getResponse: () => res }) });
      return sent;
    };
    const now = await throttled().catch((e: unknown) => e);
    const message = 'ThrottlerException: Too Many Requests';
    const code = 'over_request_rate_limit';
    const auth = { status: 429, body: { code, error_code: code, msg: message, message } };
    const storage = { status: 429, body: { statusCode: '429', error: 'TooManyRequests', message } };
    // `ThrottlerException` is what the guard threw before it had a code.
    for (const error of [new ThrottlerException(), now]) {
      expect(reply(new GoTrueExceptionFilter(), error)).toEqual(auth);
      expect(reply(new SupabaseStorageExceptionFilter(), error)).toEqual(storage);
    }
  });

  it('CLI password confirmation', async () => {
    const rec = JSON.stringify({ exchangeCode: 'e', port: 1, sub: 'u1', tries: 0 });
    const svc = build({ user, store: { 'platform_cli_offline_password:c': rec }, hits: 6, ttl: 200 });
    expect(await answer(() => svc.confirmCliPassword('c', 'u1', 'pw'))).toEqual({
      status: 429, message: 'Too many attempts. Please try again later.', code: 'RATE_LIMITED', details: { retryAfterSeconds: 200 }, retryAfter: '200',
    });
  });
});

describe('the sentences the request validation gives', () => {
  const pipe = new CodedValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const refuse = (type: Type, value: object) => answer(() => pipe.transform(value, { type: 'body', metatype: type }));
  const good = { email: EMAIL, password: PASSWORD, acceptedTerms: true };
  const terms = 'You must accept the Terms of Use, the Privacy Policy and the Data Notice';

  it('keeps the messages of the plain pipe', async () => {
    const { ValidationPipe } = jest.requireActual('@nestjs/common');
    const plain = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
    for (const v of [{ ...good, password: 'a' }, { ...good, acceptedTerms: false }, { ...good, nope: 1 }, {}, { ...good, email: 'x', password: 'a' }]) {
      const before = await answer(() => plain.transform(v, { type: 'body', metatype: SignupDto }));
      const now = await refuse(SignupDto, v);
      expect([now.status, now.message]).toEqual([before.status, before.message]);
      expect(before.code).toBeUndefined();
    }
  });

  it('password rules', async () => {
    expect(await refuse(SignupDto, { ...good, password: 'passw0rd!x' })).toEqual({
      status: 400, message: ['Password must include at least one uppercase letter'], code: 'PASSWORD_TOO_WEAK', details: { rule: 'uppercase', rules: ['uppercase'] },
    });
    const short = await refuse(SignupDto, { ...good, password: 'Aa1!' });
    expect(short).toMatchObject({ message: ['Password must be at least 8 characters long'], code: 'PASSWORD_TOO_WEAK', details: { rule: 'min_length', minLength: 8 } });
    expect((await refuse(ResetPasswordDto, { token: 't', password: 'Passw0rdxx' })).code).toBe('PASSWORD_TOO_WEAK');
    expect((await refuse(ChangePasswordDto, { newPassword: 'Password!x' })).details).toEqual({ rule: 'number', rules: ['number'] });
  });

  it.each([[SignupDto, good, 'password'], [ResetPasswordDto, { token: 't' }, 'password'], [ChangePasswordDto, {}, 'newPassword']] as Array<[Type, object, string]>)(
    'names the rule of the message it gives: %p',
    async (type, rest, field) => {
      for (const [rule, password] of [['uppercase', 'passw0rd!x'], ['lowercase', 'PASSW0RD!X'], ['number', 'Password!x'], ['punctuation', 'Passw0rdxx']] as const) {
        expect(await refuse(type, { ...rest, [field]: password })).toEqual({
          status: 400, message: [PASSWORD_RULES[rule]], code: 'PASSWORD_TOO_WEAK', details: { rule, rules: [rule] },
        });
      }
      expect((await refuse(type, { ...rest, [field]: 'Aa1!' })).details).toEqual({ rule: 'min_length', minLength: 8, rules: ['min_length'] });
    },
  );

  it('several rules at once: the first message leads', async () => {
    const a = await refuse(SignupDto, { ...good, password: 'a' });
    expect(a.message).toHaveLength(2);
    expect(a.code).toBe('PASSWORD_TOO_WEAK');
    expect((a.details as any).rules).toHaveLength(2);
    expect((a.details as any).rule).toBe((a.details as any).rules[0]);
  });

  it('terms', async () => {
    expect(await refuse(SignupDto, { ...good, acceptedTerms: false })).toEqual({ status: 400, message: [terms], code: 'TERMS_NOT_ACCEPTED' });
  });

  it('gives no code when the messages are about different things, or have none', async () => {
    expect((await refuse(SignupDto, { ...good, password: 'passw0rd!x', acceptedTerms: false })).code).toBeUndefined();
    expect((await refuse(SignupDto, { ...good, email: 'x' })).code).toBeUndefined();
    expect((await refuse(SignupDto, { ...good, password: 'passw0rd!x', nope: 1 })).code).toBeUndefined();
  });
});

it('unsubscribe link', async () => {
  let sent: any;
  const res = { status: (status: number) => ({ json: (b: any) => void (sent = { status, ...b }) }) };
  const ctrl = new (AnnouncementMailController as any)({ unsubscribeByToken: async () => false });
  await ctrl.unsubscribe('x', { headers: {} }, res);
  expect(sent).toEqual({ status: 400, unsubscribed: false, code: 'UNSUBSCRIBE_LINK_INVALID', message: 'Invalid unsubscribe link' });
});

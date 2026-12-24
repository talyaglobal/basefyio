/**
 * Sign-up code: wrong codes are capped per address, and a second request for the same address
 * cannot hand the mailbox owner an account that carries someone else's password.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { RateLimitGuard } from '../../common/guards/rate-limit.guard';

const EMAIL = 'owner@example.test';
const OWNER_PW = 'Owner!Passw0rd';
const ATTACKER_PW = 'Attacker!Passw0rd';

function build() {
  const store = new Map<string, string>();
  const redis = {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    del: jest.fn(async (k: string) => void store.delete(k)),
    hit: jest.fn(async (k: string, _windowSeconds: number) => {
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(n));
      return n;
    }),
    expire: jest.fn(async () => undefined),
  };
  const mailed: string[] = [];
  const email = {
    sendSignupVerifyEmail: jest.fn(async (_to: string, otp: string, _name?: string, _recipient?: unknown) => void mailed.push(otp)),
    sendWelcome: jest.fn(async () => undefined),
  };
  const keycloak = {
    createPlatformUser: jest.fn(async () => 'kc-new'),
    deletePlatformUser: jest.fn(async () => undefined),
  };
  const prisma = { user: { create: jest.fn(async () => ({ id: 'kc-new' })) } };
  const organizations = { ensurePersonalOrganization: jest.fn(async () => undefined) };
  const svc: AuthService = new (AuthService as any)(
    { get: () => undefined }, {}, keycloak, prisma, email, {}, redis, organizations,
  );
  jest.spyOn(svc as any, 'assertEmailAvailableForSignup').mockResolvedValue(undefined);
  jest.spyOn(svc as any, 'linkEmailInvitesToUser').mockResolvedValue(0);
  jest.spyOn(svc, 'login').mockResolvedValue({ accessToken: 'a', refreshToken: 'r' } as any);
  const lastCode = () => mailed[mailed.length - 1];
  // The per-address 60 s request limit is not what these tests are about.
  const clearRequestLimit = () => store.delete(`platform_signup_rate:${EMAIL}`);
  return { svc, store, keycloak, email, prisma, lastCode, clearRequestLimit };
}

const wrongCode = (code: string) => (code === '111111' ? '222222' : '111111');

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return ((err as HttpException).getResponse() as any).code;
  }
  throw new Error('expected a rejection');
}

describe('sign-up code attempts', () => {
  it('five wrong codes end the pending sign-up; the right code no longer works', async () => {
    const { svc, store, lastCode, keycloak } = build();
    await svc.initiateSignup({ email: EMAIL, password: OWNER_PW, acceptedTerms: true });
    const code = lastCode();
    for (let i = 0; i < 4; i++) {
      await expect(codeOf(svc.verifySignupOtp(EMAIL, wrongCode(code), OWNER_PW))).resolves.toBe('SIGNUP_OTP_INVALID');
    }
    await expect(codeOf(svc.verifySignupOtp(EMAIL, wrongCode(code), OWNER_PW))).resolves.toBe('SIGNUP_OTP_LOCKED');
    expect(store.has(`platform_signup_otp:${EMAIL}`)).toBe(false);
    expect(store.has(`platform_signup_data:${EMAIL}`)).toBe(false);
    await expect(svc.verifySignupOtp(EMAIL, code, OWNER_PW)).rejects.toThrow(/expired or not found/);
    expect(keycloak.createPlatformUser).not.toHaveBeenCalled();
  });

  it('a new request inside the window does not reset the count', async () => {
    const { svc, lastCode, clearRequestLimit } = build();
    await svc.initiateSignup({ email: EMAIL, password: OWNER_PW, acceptedTerms: true });
    for (let i = 0; i < 5; i++) await svc.verifySignupOtp(EMAIL, wrongCode(lastCode()), OWNER_PW).catch(() => undefined);
    clearRequestLimit();
    await svc.initiateSignup({ email: EMAIL, password: OWNER_PW, acceptedTerms: true });
    await expect(codeOf(svc.verifySignupOtp(EMAIL, lastCode(), OWNER_PW))).resolves.toBe('SIGNUP_OTP_LOCKED');
  });

  it('the right code with the matching password creates the account and clears the count', async () => {
    const { svc, store, keycloak, lastCode } = build();
    await svc.initiateSignup({ email: EMAIL, password: OWNER_PW, acceptedTerms: true });
    await svc.verifySignupOtp(EMAIL, wrongCode(lastCode()), OWNER_PW).catch(() => undefined);
    await expect(svc.verifySignupOtp(EMAIL, lastCode(), OWNER_PW)).resolves.toMatchObject({ accessToken: 'a' });
    expect(keycloak.createPlatformUser).toHaveBeenCalledWith(expect.objectContaining({ email: EMAIL, password: OWNER_PW }));
    expect((keycloak.createPlatformUser.mock.calls[0] as any)[0]).not.toHaveProperty('contested');
    expect(store.has(`platform_signup_otp_attempts:${EMAIL}`)).toBe(false);
  });
});

describe('a second request for the same address', () => {
  it('owner first, attacker second: the owner\'s code and password cannot create the attacker\'s account', async () => {
    const { svc, lastCode, clearRequestLimit, keycloak } = build();
    await svc.initiateSignup({ email: EMAIL, password: OWNER_PW, acceptedTerms: true });
    const ownersCode = lastCode();
    clearRequestLimit();
    await svc.initiateSignup({ email: EMAIL, password: ATTACKER_PW, acceptedTerms: true });
    const replacementCode = lastCode(); // mailed to the owner's mailbox

    // The earlier code is gone.
    if (ownersCode !== replacementCode) {
      await expect(codeOf(svc.verifySignupOtp(EMAIL, ownersCode, OWNER_PW))).resolves.toBe('SIGNUP_OTP_INVALID');
    }
    // The owner types the newest code with their own password: refused, nothing created.
    await expect(codeOf(svc.verifySignupOtp(EMAIL, replacementCode, OWNER_PW))).resolves.toBe('SIGNUP_REQUEST_REPLACED');
    expect(keycloak.createPlatformUser).not.toHaveBeenCalled();
  });

  it('a contested request needs the password: a request without it is refused', async () => {
    const { svc, lastCode, clearRequestLimit, keycloak } = build();
    await svc.initiateSignup({ email: EMAIL, password: ATTACKER_PW, acceptedTerms: true });
    clearRequestLimit();
    await svc.initiateSignup({ email: EMAIL, password: OWNER_PW, acceptedTerms: true });
    await expect(codeOf(svc.verifySignupOtp(EMAIL, lastCode()))).resolves.toBe('SIGNUP_RELOAD_REQUIRED');
    expect(keycloak.createPlatformUser).not.toHaveBeenCalled();
    // The owner (last request, their password) completes it.
    await expect(svc.verifySignupOtp(EMAIL, lastCode(), OWNER_PW)).resolves.toMatchObject({ accessToken: 'a' });
    expect(keycloak.createPlatformUser).toHaveBeenCalledWith(expect.objectContaining({ password: OWNER_PW }));
  });

  it('the same person asking again with the same password is not contested (older dashboards keep working)', async () => {
    const { svc, lastCode, clearRequestLimit } = build();
    await svc.initiateSignup({ email: EMAIL, password: OWNER_PW, acceptedTerms: true });
    clearRequestLimit();
    await svc.initiateSignup({ email: EMAIL, password: OWNER_PW, acceptedTerms: true });
    await expect(svc.verifySignupOtp(EMAIL, lastCode())).resolves.toMatchObject({ accessToken: 'a' });
  });
});

describe('sign-up code routes', () => {
  it('verify-otp and resend-otp are rate limited; the password is passed through', async () => {
    for (const m of ['verifySignupOtp', 'resendSignupOtp']) {
      expect(Reflect.getMetadata(GUARDS_METADATA, (AuthController.prototype as any)[m])).toContain(RateLimitGuard);
    }
    const authService = { verifySignupOtp: jest.fn().mockResolvedValue({}) };
    const ctrl = new AuthController(authService as any, {} as any, {} as any, {} as any, {} as any);
    await ctrl.verifySignupOtp({ email: EMAIL, otp: '123456', password: OWNER_PW } as any);
    expect(authService.verifySignupOtp).toHaveBeenCalledWith(EMAIL, '123456', OWNER_PW);
  });
});

describe('the language of the sign-up page', () => {
  it('writes the mails and starts the account', async () => {
    const { svc, lastCode, clearRequestLimit, email, prisma } = build();
    await svc.initiateSignup({ email: EMAIL, password: OWNER_PW, acceptedTerms: true, locale: 'tr' });
    expect(email.sendSignupVerifyEmail.mock.calls[0][3]).toEqual({ locale: 'tr' });
    clearRequestLimit();
    await svc.resendSignupOtp(EMAIL);
    expect(email.sendSignupVerifyEmail.mock.calls[1][3]).toEqual({ locale: 'tr' });
    await svc.verifySignupOtp(EMAIL, lastCode(), OWNER_PW);
    expect((prisma.user.create.mock.calls[0] as any)[0].data.locale).toBe('tr');
    expect(email.sendWelcome).toHaveBeenCalledWith(EMAIL, expect.any(String), { userLocale: 'tr' });
  });

  it('left out (an older dashboard, or a sign-up an older API stored): no language is written', async () => {
    const { svc, lastCode, prisma } = build();
    await svc.initiateSignup({ email: EMAIL, password: OWNER_PW, acceptedTerms: true });
    await svc.verifySignupOtp(EMAIL, lastCode(), OWNER_PW);
    expect((prisma.user.create.mock.calls[0] as any)[0].data).not.toHaveProperty('locale');
  });
});

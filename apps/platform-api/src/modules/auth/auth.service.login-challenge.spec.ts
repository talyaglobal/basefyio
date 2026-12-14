/**
 * The sign-in challenge after repeated failures (#419): after 4 failed sign-ins
 * in a row the server refuses to check the password until a challenge is passed
 * (Cloudflare Turnstile when configured, otherwise a single-use arithmetic
 * question); 10 failures lock the account for 30 minutes; a success resets both.
 * Everything here is enforced by AuthService, never only by the browser.
 */
jest.mock('minio', () => ({ Client: jest.fn().mockImplementation(() => ({})) }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../email/email.service', () => ({ EmailService: class {} }));
jest.mock('../billing/billing.service', () => ({ BillingService: class {} }));
jest.mock('../redis/redis.service', () => ({ RedisService: class {} }));
jest.mock('./keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../organizations/organizations-core.service', () => ({ OrganizationsCoreService: class {} }));

import { BadRequestException } from '@nestjs/common';
import { of } from 'rxjs';
import { AuthService } from './auth.service';

const payload = Buffer.from(JSON.stringify({ sub: 'u1' })).toString('base64url');
const TOKENS = { access_token: `h.${payload}.s`, refresh_token: 'r1', expires_in: 300, token_type: 'Bearer' };
const config = {
  get: (k: string) =>
    ({ 'keycloak.url': 'http://kc', 'keycloak.adminClientId': 'admin-cli' } as Record<string, string>)[k],
};

type Row = {
  email: string;
  failedAttempts: number;
  consecutiveFailed: number;
  lockedUntil: Date | null;
  captchaQuestion: string | null;
  captchaAnswer: string | null;
  captchaExpiresAt: Date | null;
};

function build(opts: { row?: Partial<Row>; turnstile?: 'off' | 'pass' | 'refuse'; grant?: 'ok' | 'wrong'; hasOtp?: boolean } = {}) {
  const row: Row = {
    email: 'user@example.com',
    failedAttempts: 0,
    consecutiveFailed: 0,
    lockedUntil: null,
    captchaQuestion: null,
    captchaAnswer: null,
    captchaExpiresAt: null,
    ...opts.row,
  };
  // A tiny in-memory loginSecurityState that applies Prisma's `increment` like the database does.
  const apply = (data: Record<string, any>) => {
    for (const [k, v] of Object.entries(data)) {
      (row as any)[k] = v && typeof v === 'object' && 'increment' in v ? (row as any)[k] + v.increment : v;
    }
  };
  const prisma = {
    user: {
      findUnique: jest.fn(async () => ({
        id: 'u1',
        email: 'user@example.com',
        mfaEnrolledAt: opts.hasOtp ? new Date() : null,
        notifySignIn: false,
        notifySignInNewDevice: false,
        lastLoginFingerprint: null,
      })),
      update: jest.fn(async () => ({})),
    },
    loginSecurityState: {
      upsert: jest.fn(async () => ({ ...row })),
      findUnique: jest.fn(async () => ({ ...row })),
      update: jest.fn(async (args: { data: Record<string, any> }) => {
        apply(args.data);
        return { ...row };
      }),
    },
  };
  const keycloak = {
    getPlatformUserEnabledById: jest.fn(async () => true),
    getPlatformUserSignInMethodsById: jest.fn(async () => ({ signOnMethod: 'local', hasPasswordAuth: true })),
    getPlatformUserForcePasswordChangeById: jest.fn(async () => false),
  };
  const http = {
    post: jest.fn(() => {
      if (opts.grant === 'wrong') {
        throw { response: { status: 401, data: { error: 'invalid_grant', error_description: 'Invalid user credentials' } } };
      }
      return of({ data: TOKENS });
    }),
  };
  const email = { sendSignInNotification: jest.fn(() => Promise.resolve()) };
  const mfa = {
    resolveLoginMfa: jest.fn(async () => ({ hasOtp: !!opts.hasOtp, required: false, requiredBy: [] })),
    handleGrantError: jest.fn(async () => null),
    afterLoginSuccess: jest.fn(async () => null),
  };
  const turnstile =
    !opts.turnstile || opts.turnstile === 'off'
      ? undefined
      : {
          enabled: true,
          siteKey: 'site-key',
          assertHuman: jest.fn(async () => {
            if (opts.turnstile === 'refuse') {
              throw new BadRequestException({ code: 'captcha_failed', message: 'The human check failed.' });
            }
          }),
        };
  const svc: AuthService = new (AuthService as any)(config, http, keycloak, prisma, email, {}, {}, {}, mfa, turnstile);
  return { svc, row, prisma, http, turnstile };
}

const META = { ipAddress: '203.0.113.9', userAgent: 'ua' };

describe('AuthService sign-in challenge after repeated failures (#419)', () => {
  it('the 4th wrong password in a row answers CAPTCHA_REQUIRED; the first three answer "Invalid credentials"', async () => {
    const { svc, row } = build({ grant: 'wrong' });
    for (let i = 1; i <= 3; i++) {
      await expect(svc.login('user@example.com', 'nope', META)).rejects.toThrow('Invalid credentials');
    }
    await expect(svc.login('user@example.com', 'nope', META)).rejects.toThrow('CAPTCHA_REQUIRED');
    expect(row.consecutiveFailed).toBe(4);
    expect(row.lockedUntil).toBeNull();
  });

  it('counts failures with an atomic increment, never a read-then-write', async () => {
    const { svc, prisma } = build({ grant: 'wrong' });
    await svc.login('user@example.com', 'nope', META).catch(() => undefined);
    expect(prisma.loginSecurityState.findUnique).not.toHaveBeenCalled();
    expect(prisma.loginSecurityState.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { failedAttempts: { increment: 1 }, consecutiveFailed: { increment: 1 } } }),
    );
  });

  it('the 10th failure locks the account for 30 minutes, and a locked account is refused before Keycloak', async () => {
    const { svc, row, http } = build({ grant: 'wrong', row: { failedAttempts: 9, consecutiveFailed: 3 } });
    await expect(svc.login('user@example.com', 'nope', META)).rejects.toThrow('Account is locked after 10 failed attempts');
    expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 29 * 60_000);

    http.post.mockClear();
    await expect(svc.login('user@example.com', 'right', META)).rejects.toThrow('Account is locked');
    expect(http.post).not.toHaveBeenCalled();
  });

  describe('with Turnstile configured', () => {
    it('below the threshold no token is asked for and Turnstile is not called', async () => {
      const { svc, turnstile } = build({ turnstile: 'pass', row: { consecutiveFailed: 3 } });
      await expect(svc.login('user@example.com', 'pw', META)).resolves.toMatchObject({ accessToken: TOKENS.access_token });
      expect(turnstile!.assertHuman).not.toHaveBeenCalled();
    });

    it('at the threshold, without a token: CAPTCHA_REQUIRED, the password is not checked and nothing is counted', async () => {
      const { svc, http, row } = build({ turnstile: 'pass', row: { failedAttempts: 4, consecutiveFailed: 4 } });
      await expect(svc.login('user@example.com', 'pw', META)).rejects.toThrow('CAPTCHA_REQUIRED');
      expect(http.post).not.toHaveBeenCalled();
      expect(row.failedAttempts).toBe(4);
    });

    it('the arithmetic answer is not accepted in place of the Turnstile token', async () => {
      const { svc, http } = build({
        turnstile: 'pass',
        row: { consecutiveFailed: 4, captchaQuestion: '2 + 2 = ?', captchaAnswer: '4', captchaExpiresAt: new Date(Date.now() + 60_000) },
      });
      await expect(svc.login('user@example.com', 'pw', META, '4')).rejects.toThrow('CAPTCHA_REQUIRED');
      expect(http.post).not.toHaveBeenCalled();
    });

    it('a token Cloudflare refuses stops the sign-in before the password check, uncounted', async () => {
      const { svc, http, row, turnstile } = build({ turnstile: 'refuse', row: { failedAttempts: 5, consecutiveFailed: 5 } });
      await expect(svc.login('user@example.com', 'pw', META, undefined, undefined, 'forged')).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(turnstile!.assertHuman).toHaveBeenCalledWith('forged', '203.0.113.9', 'sign-in');
      expect(http.post).not.toHaveBeenCalled();
      expect(row.failedAttempts).toBe(5);
    });

    it('a valid token lets the password be checked; a success resets every counter', async () => {
      const { svc, row, turnstile } = build({ turnstile: 'pass', row: { failedAttempts: 6, consecutiveFailed: 6 } });
      await expect(svc.login('user@example.com', 'pw', META, undefined, undefined, 'tok')).resolves.toMatchObject({
        accessToken: TOKENS.access_token,
      });
      expect(turnstile!.assertHuman).toHaveBeenCalledTimes(1);
      expect(row).toMatchObject({ failedAttempts: 0, consecutiveFailed: 0, lockedUntil: null });
    });

    it('a valid token with a wrong password counts one more failure and asks for a new check', async () => {
      const { svc, row } = build({ turnstile: 'pass', grant: 'wrong', row: { failedAttempts: 4, consecutiveFailed: 4 } });
      await expect(svc.login('user@example.com', 'nope', META, undefined, undefined, 'tok')).rejects.toThrow('CAPTCHA_REQUIRED');
      expect(row).toMatchObject({ failedAttempts: 5, consecutiveFailed: 5 });
    });

    it('an account with an authenticator is asked for its code before the single-use check is spent', async () => {
      const { svc, turnstile } = build({ turnstile: 'pass', hasOtp: true, row: { consecutiveFailed: 4 } });
      await expect(svc.login('user@example.com', 'pw', META, undefined, undefined, 'tok')).rejects.toMatchObject({
        response: { code: 'MFA_REQUIRED' },
      });
      expect(turnstile!.assertHuman).not.toHaveBeenCalled();
    });

    it('getLoginCaptcha names Turnstile and its site key, and writes nothing', async () => {
      const { svc, prisma } = build({ turnstile: 'pass', row: { consecutiveFailed: 4 } });
      expect(await svc.getLoginCaptcha(' User@Example.com ')).toEqual({ required: true, provider: 'turnstile', siteKey: 'site-key' });
      expect(prisma.loginSecurityState.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { email: 'user@example.com' } }),
      );
      expect(prisma.loginSecurityState.update).not.toHaveBeenCalled();
      expect(prisma.loginSecurityState.upsert).not.toHaveBeenCalled();
    });
  });

  describe('without Turnstile (arithmetic question)', () => {
    const fresh = { consecutiveFailed: 4, captchaQuestion: '3 + 4 = ?', captchaAnswer: '7', captchaExpiresAt: new Date(Date.now() + 60_000) };

    it('getLoginCaptcha is "not required" below the threshold and creates no row', async () => {
      const { svc, prisma } = build({ row: { consecutiveFailed: 2 } });
      expect(await svc.getLoginCaptcha('user@example.com')).toEqual({ required: false });
      expect(prisma.loginSecurityState.upsert).not.toHaveBeenCalled();
      expect(prisma.loginSecurityState.update).not.toHaveBeenCalled();
    });

    it('getLoginCaptcha stores a question at the threshold', async () => {
      const { svc, row } = build({ row: { consecutiveFailed: 4 } });
      const r = await svc.getLoginCaptcha('user@example.com');
      expect(r).toMatchObject({ required: true, provider: 'question', question: row.captchaQuestion });
      expect(row.captchaAnswer).toMatch(/^\d+$/);
    });

    it('no question issued yet: CAPTCHA_REQUIRED, no password check', async () => {
      const { svc, http } = build({ row: { consecutiveFailed: 4 } });
      await expect(svc.login('user@example.com', 'pw', META, '7')).rejects.toThrow('CAPTCHA_REQUIRED');
      expect(http.post).not.toHaveBeenCalled();
    });

    it('a wrong answer is refused, uncounted, and spends the question', async () => {
      const { svc, http, row } = build({ row: { ...fresh, failedAttempts: 4 } });
      await expect(svc.login('user@example.com', 'pw', META, '8')).rejects.toThrow('Invalid captcha answer');
      expect(http.post).not.toHaveBeenCalled();
      expect(row).toMatchObject({ failedAttempts: 4, captchaAnswer: null, captchaQuestion: null });
    });

    it('a right answer is single use: it cannot be replayed with another password', async () => {
      const { svc, row, http } = build({ grant: 'wrong', row: { ...fresh, failedAttempts: 4 } });
      await expect(svc.login('user@example.com', 'guess1', META, '7')).rejects.toThrow('CAPTCHA_REQUIRED');
      expect(http.post).toHaveBeenCalledTimes(1);
      expect(row).toMatchObject({ failedAttempts: 5, captchaAnswer: null });
      await expect(svc.login('user@example.com', 'guess2', META, '7')).rejects.toThrow('CAPTCHA_REQUIRED');
      expect(http.post).toHaveBeenCalledTimes(1);
    });

    it('a right answer and the right password sign in and reset the counters', async () => {
      const { svc, row } = build({ row: { ...fresh, failedAttempts: 7 } });
      await expect(svc.login('user@example.com', 'pw', META, ' 7 ')).resolves.toMatchObject({ accessToken: TOKENS.access_token });
      expect(row).toMatchObject({ failedAttempts: 0, consecutiveFailed: 0, captchaAnswer: null });
    });
  });
});

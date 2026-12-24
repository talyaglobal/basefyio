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

import { BadRequestException, HttpException } from '@nestjs/common';
import { Observable, of } from 'rxjs';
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

/** The refusal while a challenge is due: a stable code, whatever the human text says. */
const CAPTCHA = { response: { code: 'CAPTCHA_REQUIRED' } };

function build(
  opts: {
    row?: Partial<Row>;
    turnstile?: 'off' | 'pass' | 'refuse' | 'refuse-junk';
    grant?: 'ok' | 'wrong';
    hasOtp?: boolean;
    grantDelayMs?: number;
    redis?: 'ok' | 'down' | 'hang';
  } = {},
) {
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
      upsert: jest.fn(async (args: { update: Record<string, any> }) => {
        apply(args.update);
        return { ...row };
      }),
      findUnique: jest.fn(async () => ({ ...row })),
      update: jest.fn(async (args: { data: Record<string, any> }) => {
        apply(args.data);
        return { ...row };
      }),
      updateMany: jest.fn(async (args: { where: Record<string, any>; data: Record<string, any> }) => {
        const w = args.where;
        if ('captchaAnswer' in w && row.captchaAnswer !== w.captchaAnswer) return { count: 0 };
        if (w.captchaExpiresAt?.gt && !(row.captchaExpiresAt && row.captchaExpiresAt > w.captchaExpiresAt.gt)) {
          return { count: 0 };
        }
        apply(args.data);
        return { count: 1 };
      }),
    },
  };
  // Redis SET NX EX and the compare-and-delete release, like the real server.
  const store = new Map<string, string>();
  const redisClient = {
    set: jest.fn(async (key: string, value: string, ..._args: unknown[]) => {
      if (opts.redis === 'down') throw new Error('ECONNREFUSED');
      if (opts.redis === 'hang') return new Promise<string | null>(() => undefined);
      if (store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
    eval: jest.fn(async (_script: string, _n: number, key: string, token: string) => {
      if (store.get(key) !== token) return 0;
      store.delete(key);
      return 1;
    }),
  };
  const redis = { getClient: () => redisClient };
  const keycloak = {
    getPlatformUserEnabledById: jest.fn(async () => true),
    getPlatformUserSignInMethodsById: jest.fn(async () => ({ signOnMethod: 'local', hasPasswordAuth: true })),
    getPlatformUserForcePasswordChangeById: jest.fn(async () => false),
  };
  const http = {
    post: jest.fn(() => {
      const fail = { response: { status: 401, data: { error: 'invalid_grant', error_description: 'Invalid user credentials' } } };
      if (opts.grantDelayMs) {
        // An observable that answers later, like a real HTTP call: lets parallel requests overlap.
        return new Observable((sub) => {
          const t = setTimeout(() => {
            if (opts.grant === 'wrong') sub.error(fail);
            else {
              sub.next({ data: TOKENS });
              sub.complete();
            }
          }, opts.grantDelayMs);
          return () => clearTimeout(t);
        });
      }
      if (opts.grant === 'wrong') throw fail;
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
          assertHuman: jest.fn(async (token?: string) => {
            if (opts.turnstile === 'refuse-junk' && token === 'junk') {
              // A real siteverify round trip takes a while: keeps the junk requests in flight.
              await new Promise((r) => setTimeout(r, 20));
              throw new BadRequestException({ code: 'captcha_failed', message: 'The human check failed.' });
            }
            if (opts.turnstile === 'refuse') {
              throw new BadRequestException({ code: 'captcha_failed', message: 'The human check failed.' });
            }
          }),
        };
  const svc: AuthService = new (AuthService as any)(config, http, keycloak, prisma, email, {}, redis, {}, mfa, turnstile);
  return { svc, row, prisma, http, turnstile, store, redisClient };
}

const META = { ipAddress: '203.0.113.9', userAgent: 'ua' };

describe('AuthService sign-in challenge after repeated failures (#419)', () => {
  it('the 4th wrong password in a row answers CAPTCHA_REQUIRED; the first three answer "Invalid credentials"', async () => {
    const { svc, row } = build({ grant: 'wrong' });
    for (let i = 1; i <= 3; i++) {
      await expect(svc.login('user@example.com', 'nope', META)).rejects.toThrow('Invalid credentials');
    }
    await expect(svc.login('user@example.com', 'nope', META)).rejects.toMatchObject(CAPTCHA);
    expect(row.consecutiveFailed).toBe(4);
    expect(row.lockedUntil).toBeNull();
  });

  it('counts failures with an atomic increment, never a read-then-write', async () => {
    const { svc, prisma } = build({ grant: 'wrong' });
    await svc.login('user@example.com', 'nope', META).catch(() => undefined);
    // The only read is the guarded re-read that decides; the count itself is never read-then-written.
    expect(prisma.loginSecurityState.findUnique).toHaveBeenCalledTimes(1);
    // Also for an account that has no row yet: the failure that creates it counts.
    expect(prisma.loginSecurityState.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ create: { email: 'user@example.com', failedAttempts: 1, consecutiveFailed: 1 }, update: { failedAttempts: { increment: 1 }, consecutiveFailed: { increment: 1 } } }),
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
      await expect(svc.login('user@example.com', 'pw', META)).rejects.toMatchObject(CAPTCHA);
      expect(http.post).not.toHaveBeenCalled();
      expect(row.failedAttempts).toBe(4);
    });

    it('the arithmetic answer is not accepted in place of the Turnstile token', async () => {
      const { svc, http } = build({
        turnstile: 'pass',
        row: { consecutiveFailed: 4, captchaQuestion: '2 + 2 = ?', captchaAnswer: '4', captchaExpiresAt: new Date(Date.now() + 60_000) },
      });
      await expect(svc.login('user@example.com', 'pw', META, '4')).rejects.toMatchObject(CAPTCHA);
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
      await expect(svc.login('user@example.com', 'nope', META, undefined, undefined, 'tok')).rejects.toMatchObject(CAPTCHA);
      expect(row).toMatchObject({ failedAttempts: 5, consecutiveFailed: 5 });
    });

    it('an account with an authenticator is asked for its code before the single-use check is spent', async () => {
      const { svc, turnstile } = build({ turnstile: 'pass', hasOtp: true, row: { consecutiveFailed: 4 } });
      await expect(svc.login('user@example.com', 'pw', META, undefined, undefined, 'tok')).rejects.toMatchObject({
        response: { code: 'MFA_REQUIRED' },
      });
      expect(turnstile!.assertHuman).not.toHaveBeenCalled();
    });

    it('two-factor account at the threshold: the check is asked for first, before the code', async () => {
      const { svc, turnstile } = build({ turnstile: 'pass', hasOtp: true, row: { consecutiveFailed: 4 } });
      await expect(svc.login('user@example.com', 'pw', META)).rejects.toMatchObject(CAPTCHA);
      expect(turnstile!.assertHuman).not.toHaveBeenCalled();
    });

    it('two-factor account at the threshold signs in with code plus token', async () => {
      const { svc, turnstile, http, row } = build({ turnstile: 'pass', hasOtp: true, row: { failedAttempts: 4, consecutiveFailed: 4 } });
      await expect(svc.login('user@example.com', 'pw', META, undefined, '123 456', 'tok')).resolves.toMatchObject({
        accessToken: TOKENS.access_token,
      });
      expect(turnstile!.assertHuman).toHaveBeenCalledWith('tok', '203.0.113.9', 'sign-in');
      expect(new URLSearchParams((http.post.mock.calls[0] as unknown as [string, string])[1]).get('totp')).toBe('123456');
      expect(row).toMatchObject({ failedAttempts: 0, consecutiveFailed: 0 });
    });

    it('a login page from before this release reads `code` and prints `message`: the message says to reload', async () => {
      const { svc } = build({ turnstile: 'pass', grant: 'wrong', row: { consecutiveFailed: 3 } });
      const err = await svc.login('user@example.com', 'nope', META).catch((e) => e);
      expect(err.getStatus()).toBe(401);
      expect(err.getResponse()).toMatchObject({
        code: 'CAPTCHA_REQUIRED',
        message: 'Too many failed sign-in attempts. Reload this page to complete the human check.',
      });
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

  describe('one password check per email at a time', () => {
    const guardKey = () =>
      'platform_login_inflight:' + require('crypto').createHash('sha256').update('user@example.com').digest('hex');
    const tick = () => new Promise((r) => setImmediate(r));

    it('parallel wrong passwords: at most THRESHOLD reach the password check without a challenge', async () => {
      const THRESHOLD = 4;
      const { svc, http, row } = build({ turnstile: 'pass', grant: 'wrong', grantDelayMs: 5 });
      const outcomes: string[] = [];
      // Five waves of 25 simultaneous guesses, no Turnstile token on any of them.
      for (let wave = 0; wave < 5; wave++) {
        const results = await Promise.allSettled(
          Array.from({ length: 25 }, () => svc.login('user@example.com', 'guess', META)),
        );
        for (const r of results) {
          const e = (r as PromiseRejectedResult).reason;
          outcomes.push(e?.getResponse?.().code ?? e?.message ?? String(e));
        }
      }
      expect(http.post.mock.calls.length).toBeLessThanOrEqual(THRESHOLD);
      expect(row.failedAttempts).toBe(http.post.mock.calls.length); // every check counted, nothing else
      expect(outcomes).toContain('CAPTCHA_REQUIRED');
    });

    it('a junk-token flood past the threshold never takes the guard, and a real sign-in goes through meanwhile', async () => {
      const { svc, redisClient, row, turnstile } = build({
        turnstile: 'refuse-junk',
        grantDelayMs: 5,
        row: { failedAttempts: 5, consecutiveFailed: 5 },
      });
      const flood = Array.from({ length: 40 }, () =>
        svc.login('user@example.com', 'nope', META, undefined, undefined, 'junk').catch((e) => e),
      );
      const real = svc.login('user@example.com', 'pw', META, undefined, undefined, 'good-token');
      await expect(real).resolves.toMatchObject({ accessToken: TOKENS.access_token });
      const junk = await Promise.all(flood);
      expect(junk.every((e) => e instanceof BadRequestException)).toBe(true);
      expect(redisClient.set).toHaveBeenCalledTimes(1); // only the real sign-in took it
      expect(turnstile!.assertHuman).toHaveBeenCalledTimes(41); // one siteverify per token
      expect(row.failedAttempts).toBe(0);
    });

    it('the password-reset sign-in goes through while junk requests are in flight', async () => {
      // resetPassword clears the counters, then calls login() with the new password (auth.service.ts).
      const { svc, row, redisClient } = build({
        turnstile: 'refuse-junk',
        grantDelayMs: 5,
        row: { failedAttempts: 9, consecutiveFailed: 9 },
      });
      const flood = Array.from({ length: 40 }, () =>
        svc.login('user@example.com', 'nope', META, undefined, undefined, 'junk').catch((e) => e),
      );
      await new Promise((r) => setTimeout(r, 5)); // the junk requests are now waiting on siteverify
      Object.assign(row, { failedAttempts: 0, consecutiveFailed: 0, lockedUntil: null }); // what the reset does
      await expect(svc.login('user@example.com', 'new-password', META)).resolves.toMatchObject({
        accessToken: TOKENS.access_token,
      });
      await Promise.all(flood);
      expect(redisClient.set).toHaveBeenCalledTimes(1);
    });

    it('a request that finds the guard taken waits, and succeeds once it is released', async () => {
      const { svc, store } = build();
      store.set(guardKey(), 'other');
      setTimeout(() => store.delete(guardKey()), 300);
      const t0 = Date.now();
      await expect(svc.login('user@example.com', 'pw', META)).resolves.toMatchObject({ accessToken: TOKENS.access_token });
      expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
    });

    it('a guard held past the wait gives 429, counts nothing and never reaches Keycloak', async () => {
      const { svc, http, row, store } = build({ grant: 'wrong' });
      store.set(guardKey(), 'other');
      const err = await svc.login(' USER@example.com', 'nope', META).catch((e) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect(err.getStatus()).toBe(429);
      expect(err.getResponse()).toMatchObject({ code: 'SIGN_IN_IN_PROGRESS' });
      expect(http.post).not.toHaveBeenCalled();
      expect(row.failedAttempts).toBe(0);
      expect(store.get(guardKey())).toBe('other'); // someone else's guard is left alone
    });

    it('a refusal decided under the guard (challenge became due while waiting) is not counted', async () => {
      const { svc, http, row, prisma } = build({ turnstile: 'pass', row: { failedAttempts: 3, consecutiveFailed: 3 } });
      // The unguarded read says 3; by the time the guard is held another request has made it 4.
      prisma.loginSecurityState.findUnique.mockImplementationOnce(async () => ({ ...row, consecutiveFailed: 4 }));
      await expect(svc.login('user@example.com', 'pw', META)).rejects.toMatchObject(CAPTCHA);
      expect(http.post).not.toHaveBeenCalled();
      expect(row.failedAttempts).toBe(3);
    });

    it('the guard is set with NX and an expiry, and released after success and after failure', async () => {
      for (const grant of ['ok', 'wrong'] as const) {
        const { svc, store, redisClient } = build({ grant });
        await svc.login('user@example.com', 'pw', META).catch(() => undefined);
        await tick();
        expect(redisClient.set).toHaveBeenCalledWith(expect.stringMatching(/^platform_login_inflight:[0-9a-f]{64}$/), expect.any(String), 'EX', 30, 'NX');
        expect(store.size).toBe(0);
      }
    });

    it('Redis down: sign-in still works (the counters and the per-IP limit still apply)', async () => {
      const { svc } = build({ redis: 'down' });
      await expect(svc.login('user@example.com', 'pw', META)).resolves.toMatchObject({ accessToken: TOKENS.access_token });
    });

    it('Redis hangs: sign-in still completes within the bound', async () => {
      const { svc } = build({ redis: 'hang' });
      const t0 = Date.now();
      await expect(svc.login('user@example.com', 'pw', META)).resolves.toMatchObject({ accessToken: TOKENS.access_token });
      expect(Date.now() - t0).toBeLessThan(1500);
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

    it('getLoginCaptcha without an email is a 400, not an internal error', async () => {
      const { svc } = build({ row: { consecutiveFailed: 0 } });
      await expect(svc.getLoginCaptcha(undefined)).rejects.toMatchObject({ status: 400 });
      await expect(svc.getLoginCaptcha('  ')).rejects.toMatchObject({ status: 400 });
    });

    it('getLoginCaptcha stores a question at the threshold', async () => {
      const { svc, row } = build({ row: { consecutiveFailed: 4 } });
      const r = await svc.getLoginCaptcha('user@example.com');
      expect(r).toMatchObject({ required: true, provider: 'question', question: row.captchaQuestion });
      expect(row.captchaAnswer).toMatch(/^\d+$/);
    });

    it('no question issued yet: CAPTCHA_REQUIRED, no password check', async () => {
      const { svc, http } = build({ row: { consecutiveFailed: 4 } });
      await expect(svc.login('user@example.com', 'pw', META, '7')).rejects.toMatchObject(CAPTCHA);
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
      await expect(svc.login('user@example.com', 'guess1', META, '7')).rejects.toMatchObject(CAPTCHA);
      expect(http.post).toHaveBeenCalledTimes(1);
      expect(row).toMatchObject({ failedAttempts: 5, captchaAnswer: null });
      await expect(svc.login('user@example.com', 'guess2', META, '7')).rejects.toMatchObject(CAPTCHA);
      expect(http.post).toHaveBeenCalledTimes(1);
    });

    it('the question is spent with a conditional update: a second use of the same answer fails', async () => {
      const { svc, prisma } = build({ row: { ...fresh } });
      await expect(svc.login('user@example.com', 'pw', META, '7')).resolves.toBeDefined();
      expect(prisma.loginSecurityState.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ email: 'user@example.com', captchaAnswer: '7' }) }),
      );
    });

    it('a right answer and the right password sign in and reset the counters', async () => {
      const { svc, row } = build({ row: { ...fresh, failedAttempts: 7 } });
      await expect(svc.login('user@example.com', 'pw', META, ' 7 ')).resolves.toMatchObject({ accessToken: TOKENS.access_token });
      expect(row).toMatchObject({ failedAttempts: 0, consecutiveFailed: 0, captchaAnswer: null });
    });
  });
});

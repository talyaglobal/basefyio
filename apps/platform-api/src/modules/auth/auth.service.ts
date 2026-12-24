import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Optional,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  NotFoundException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import * as Minio from 'minio';
import { PassThrough } from 'stream';
import { KeycloakAdminService } from './keycloak-admin.service';
import { PRIVACY_VERSION, TERMS_VERSION } from './dto/signup.dto';
import { PASSWORD_MIN_LENGTH, authError, rateLimited, windowLeft } from '../../common/errors/auth-errors';
import { PrismaService } from '../../prisma/prisma.service';
import { toTourPreferences } from './tour-preferences.service';
import { EmailService } from '../email/email.service';
import { BillingService } from '../billing/billing.service';
import { RedisService } from '../redis/redis.service';
import { getDisplayName, nameFromOAuthClaims } from '../../common/utils/display-name';
import { escapeLike } from '../../common/utils/escape-like';
import { OrganizationsCoreService } from '../organizations/organizations-core.service';
import { LoginMfaState, PlatformMfaService } from './platform-mfa.service';
import { TurnstileService } from './turnstile.service';
import { isKeycloakSsoResetState, KeycloakSsoResetService } from './keycloak-sso-reset.service';
import { COUNT_HIT } from '../../common/guards/rate-limit.guard';
import { decodeOAuthState, encodeOAuthState, platformReturnOrigins, safeReturnUrl } from './oauth-redirect';
import {
  installKeycloakGuard,
  isKeycloakCircuitClosed,
  isKeycloakUnavailable,
  keycloakResilienceSettings,
  optionalKeycloakLookup,
  rethrowIfKeycloakDown,
  withKeycloakCallOptions,
  withKeycloakDeadline,
} from '../../common/auth/keycloak-resilience';
import {
  platformJwksUri,
  jwksSigningKeyLookup,
  SigningKeyLookup,
  verifiedSignOutClaims,
} from '../../common/auth/platform-signout-token';
import {
  platformRevocationTtlSeconds,
  recordEndedPlatformSessions,
} from '../../common/auth/platform-session-revocation';
import { sessionIdOf } from '../../common/auth/session-revocation';
import { coded } from '../../common/errors/coded';

/** Marks a stored password reset token that is a digest, not the token itself. */
const RESET_DIGEST_PREFIX = 'sha256:';
const resetTokenDigest = (token: string) => RESET_DIGEST_PREFIX + createHash('sha256').update(token, 'utf8').digest('hex');
/** Two-factor refusals the login's catch-all must pass through unchanged (#196). */
const MFA_LOGIN_CODES = new Set(['MFA_REQUIRED', 'MFA_ENROLLMENT_REQUIRED']);

/** How long GET /auth/profile waits for the identity server's extra details. */
export const PROFILE_IDENTITY_DEADLINE_MS = 4_000;

/** `p`, or a rejection after `ms`; the slow call itself is left to finish in the background. */
/** Equal strings, compared in constant time (hashes first, so lengths do not leak). */
export function sameSecret(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a, 'utf8').digest();
  const hb = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

export function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer));
}
const isMfaLoginSignal = (e: unknown): e is HttpException => {
  if (!(e instanceof HttpException)) return false;
  const body = e.getResponse();
  return typeof body === 'object' && body !== null && MFA_LOGIN_CODES.has(String((body as { code?: unknown }).code));
};

type RolePermissionKey =
  | 'canAccessManagement'
  | 'canManageUsers'
  | 'canManageTeams'
  | 'canManagePlans'
  | 'canManageUserPackages'
  | 'canModerateFeedback'
  | 'canViewAuditLogs'
  | 'canViewRootAlerts';

type RolePermissionMatrix = Record<RolePermissionKey, boolean>;

/** The human check an account has to pass before its next password is looked at. */
export type LoginChallenge = { provider: 'turnstile'; siteKey: string } | { provider: 'question'; question: string };
export interface LoginChallengeAnswer {
  captchaAnswer?: string;
  turnstileToken?: string;
  ip?: string;
}

type SignedInDevice = { id: string; keycloakUserId: string; sessionId: string };

/** Shape of the CLI login nonce: 32 random bytes, hex. */
export const CLI_NONCE_RE = /^[a-f0-9]{64}$/;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly minioClient: Minio.Client;
  private readonly minioPublicEndpoint: string;
  private readonly minioPublicPort: number;
  private readonly minioPublicSsl: boolean;
  private static readonly AVATAR_BUCKET = 'bf-platform-avatars';
  private static readonly MAX_FAILED_ATTEMPTS = 10;
  static readonly CAPTCHA_AFTER_CONSECUTIVE_FAILED = 4;
  private static readonly CAPTCHA_TTL_MS = 5 * 60 * 1000;
  private static readonly ACCOUNT_LOCK_MS = 30 * 60 * 1000;
  private static readonly PASSWORD_PUNCTUATION_REGEX = /[!-/:-@[-`{-~]/;
  private static readonly DEFAULT_ROLE_PERMISSIONS: Record<
    'USER' | 'ADMIN' | 'ROOT',
    RolePermissionMatrix
  > = {
    USER: {
      canAccessManagement: false,
      canManageUsers: false,
      canManageTeams: false,
      canManagePlans: false,
      canManageUserPackages: false,
      canModerateFeedback: false,
      canViewAuditLogs: false,
      canViewRootAlerts: false,
    },
    ADMIN: {
      canAccessManagement: true,
      canManageUsers: true,
      canManageTeams: true,
      canManagePlans: true,
      canManageUserPackages: true,
      canModerateFeedback: true,
      canViewAuditLogs: false,
      canViewRootAlerts: false,
    },
    ROOT: {
      canAccessManagement: true,
      canManageUsers: true,
      canManageTeams: true,
      canManagePlans: true,
      canManageUserPackages: true,
      canModerateFeedback: true,
      canViewAuditLogs: true,
      canViewRootAlerts: true,
    },
  };

  // Redis key prefixes for pending signup state
  private readonly SIGNUP_OTP_PREFIX = 'platform_signup_otp';
  private readonly SIGNUP_DATA_PREFIX = 'platform_signup_data';
  private readonly SIGNUP_RATE_PREFIX = 'platform_signup_rate';
  private readonly SIGNUP_OTP_TTL = 600;   // 10 minutes
  private readonly SIGNUP_RATE_TTL = 60;   // 1 resend per 60 seconds
  // Wrong sign-up codes per address; the window starts at the first wrong code and a new
  // sign-up request for the address does not reset it.
  private readonly SIGNUP_OTP_ATTEMPTS_PREFIX = 'platform_signup_otp_attempts';
  private static readonly SIGNUP_OTP_MAX_ATTEMPTS = 5;

  // Current-password checks of the self-service password change, per account
  private static readonly PASSWORD_CHANGE_ATTEMPTS_PREFIX = 'platform_pwchange_attempts';
  private static readonly PASSWORD_CHANGE_MAX_ATTEMPTS = 10;
  private static readonly PASSWORD_CHANGE_WINDOW_S = 15 * 60;

  // Redis key prefixes for CLI browser-based login flow
  private readonly CLI_LOGIN_STATE_PREFIX = 'platform_cli_login_state';
  private readonly CLI_LOGIN_EXCHANGE_PREFIX = 'platform_cli_login_exchange';
  // A pending prompt=none round trip that gives the CLI its own offline session
  private readonly CLI_OFFLINE_ATTEMPT_PREFIX = 'platform_cli_offline_attempt';
  // An optional password confirmation for the CLI's own session (no Keycloak browser session)
  private readonly CLI_OFFLINE_PASSWORD_PREFIX = 'platform_cli_offline_password';
  private readonly CLI_OFFLINE_PASSWORD_TTL = 300; // 5 minutes to type the password
  private static readonly CLI_PASSWORD_MAX_TRIES = 3;
  private static readonly CLI_PASSWORD_USER_MAX = 5;
  private static readonly CLI_PASSWORD_USER_WINDOW_S = 300;
  private readonly CLI_LOGIN_STATE_TTL = 300;    // 5 minutes for user to authenticate
  private readonly CLI_LOGIN_EXCHANGE_TTL = 60;  // 60 seconds one-time code window

  /** Password-reset magic link TTL (must match email copy). */
  private static readonly PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;

  constructor(
    private readonly config: ConfigService,
    private readonly http: HttpService,
    private readonly keycloak: KeycloakAdminService,
    private readonly prisma: PrismaService,
    private readonly email: EmailService,
    private readonly billing: BillingService,
    private readonly redis: RedisService,
    private readonly organizations: OrganizationsCoreService,
    // Optional so a module that builds AuthService without it keeps working;
    // the login then behaves as before (no second factor asked).
    @Optional() private readonly mfa?: PlatformMfaService,
    // Optional for the same reason: without it the sign-in challenge after
    // repeated failures is the built-in arithmetic question (#419).
    @Optional() private readonly turnstile?: TurnstileService,
    // Optional for the same reason: without it social sign-in opens Keycloak
    // directly, as before (no reset of a leftover Keycloak browser session).
    @Optional() private readonly ssoReset?: KeycloakSsoResetService,
  ) {
    installKeycloakGuard(this.http?.axiosRef, this.config);
    const accessKey = this.config.get<string>('minio.accessKey') || 'kolaybase';
    const secretKey = this.config.get<string>('minio.secretKey') || 'kolaybase_secret';
    this.minioClient = new Minio.Client({
      endPoint: this.config.get<string>('minio.endpoint') || 'localhost',
      port: this.config.get<number>('minio.port') || 9000,
      useSSL: this.config.get<boolean>('minio.useSsl') || false,
      accessKey,
      secretKey,
    });
    this.minioPublicEndpoint = this.config.get<string>('minio.publicEndpoint') || 'localhost';
    this.minioPublicPort = this.config.get<number>('minio.publicPort') || 9000;
    this.minioPublicSsl = this.config.get<string>('minio.publicSsl') === 'true';
  }

  /** The public avatar bucket exists before anyone uploads, so a missing bucket or policy shows at boot, not on a profile save. */
  onApplicationBootstrap(): void {
    this.ensureAvatarBucket().catch((err) =>
      this.logger.warn(`Avatar bucket ${AuthService.AVATAR_BUCKET} is not ready: ${err?.message ?? err}`),
    );
  }

  private async ensureAvatarBucket(): Promise<void> {
    const exists = await this.minioClient.bucketExists(AuthService.AVATAR_BUCKET);
    if (!exists) {
      await this.minioClient.makeBucket(AuthService.AVATAR_BUCKET);
      const policy = JSON.stringify({
        Version: '2012-10-17',
        Statement: [
          {
            Effect: 'Allow',
            Principal: { AWS: ['*'] },
            Action: ['s3:GetObject'],
            Resource: [`arn:aws:s3:::${AuthService.AVATAR_BUCKET}/*`],
          },
        ],
      });
      await this.minioClient.setBucketPolicy(AuthService.AVATAR_BUCKET, policy);
      this.logger.log(`Created public avatar bucket: ${AuthService.AVATAR_BUCKET}`);
    }
  }

  private generateOtp(): string {
    return String(randomInt(100000, 999999));
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  private decodeJwtSubject(token: string): string | null {
    try {
      const [, payload] = token.split('.');
      if (!payload) return null;
      const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return typeof json?.sub === 'string' ? json.sub : null;
    } catch {
      return null;
    }
  }

  /** Stamps last_login_at for sign-ins that never pass login() (Google, token refresh); at most once an hour per user. */
  private touchLastLogin(accessToken: string): void {
    const sub = this.decodeJwtSubject(accessToken);
    if (!sub) return;
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    this.prisma.user
      .updateMany({
        where: { id: sub, OR: [{ lastLoginAt: null }, { lastLoginAt: { lt: hourAgo } }] },
        data: { lastLoginAt: new Date() },
      })
      .catch(() => {});
  }

  private buildLoginFingerprint(meta?: { ipAddress?: string; userAgent?: string }): string {
    const ip = (meta?.ipAddress || '').trim();
    const ua = (meta?.userAgent || '').trim().toLowerCase();
    return createHash('sha256').update(`${ip}|${ua}`).digest('hex');
  }

  private ensureStrongPassword(password: string): void {
    if (password.length < PASSWORD_MIN_LENGTH) {
      throw new BadRequestException(authError.passwordTooWeak('min_length'));
    }
    if (!/[A-Z]/.test(password)) {
      throw new BadRequestException(authError.passwordTooWeak('uppercase'));
    }
    if (!/[a-z]/.test(password)) {
      throw new BadRequestException(authError.passwordTooWeak('lowercase'));
    }
    if (!/[0-9]/.test(password)) {
      throw new BadRequestException(authError.passwordTooWeak('number'));
    }
    if (!AuthService.PASSWORD_PUNCTUATION_REGEX.test(password)) {
      throw new BadRequestException(authError.passwordTooWeak('punctuation'));
    }
  }

  /**
   * Block signup for an email that already has a real (DB-backed) account. If a
   * Keycloak user exists but our DB has no matching row, it's an orphan from a
   * previously failed signup — delete it so the email becomes usable again
   * (otherwise the user is stuck: can't sign up, and has no real account to
   * sign in to).
   */
  private async assertEmailAvailableForSignup(email: string): Promise<void> {
    const existingDbUser = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });
    if (existingDbUser) {
      throw new ConflictException(authError.accountExists());
    }
    const orphan = await this.keycloak.findPlatformUserByEmail(email);
    if (orphan?.id) {
      this.logger.warn(`Removing orphan Keycloak user ${orphan.id} for "${email}" (no DB record)`);
      await this.keycloak.deletePlatformUser(orphan.id).catch(() => {});
    }
  }

  private generateCaptcha(): { question: string; answer: string } {
    const a = randomInt(1, 10);
    const b = randomInt(1, 10);
    return {
      question: `${a} + ${b} = ?`,
      answer: String(a + b),
    };
  }

  /**
   * Counts one failed sign-in. The increment is done by the database in one
   * statement (#419): a read-then-write let parallel guesses overwrite each
   * other's count, so a burst of wrong passwords counted as one and never
   * reached the challenge or the lock. An account without a row (it never failed
   * a sign-in, and `login()` never saw it) gets one with this failure counted.
   */
  async registerFailedLogin(email: string): Promise<{
    failedAttempts: number;
    consecutiveFailed: number;
    locked: boolean;
  }> {
    const state = await this.prisma.loginSecurityState.upsert({
      where: { email },
      create: { email, failedAttempts: 1, consecutiveFailed: 1 },
      update: { failedAttempts: { increment: 1 }, consecutiveFailed: { increment: 1 } },
      select: { failedAttempts: true, consecutiveFailed: true },
    });
    const failedAttempts = state?.failedAttempts ?? 0;
    const consecutiveFailed = state?.consecutiveFailed ?? 0;
    const locked = failedAttempts >= AuthService.MAX_FAILED_ATTEMPTS;
    if (locked) {
      await this.prisma.loginSecurityState.update({
        where: { email },
        data: { lockedUntil: new Date(Date.now() + AuthService.ACCOUNT_LOCK_MS) },
      });
    }
    return { failedAttempts, consecutiveFailed, locked };
  }

  /** True when sign-in after repeated failures asks for Cloudflare Turnstile rather than the arithmetic question. */
  private get loginUsesTurnstile(): boolean {
    return !!this.turnstile?.enabled;
  }

  /**
   * The refusal while the challenge is due (#419). `code` is what the current
   * login page reads. `message` is what a login page loaded before this release
   * prints when it finds no arithmetic question to show (it tests `code`, asks
   * GET /auth/captcha, then toasts the message): a sentence telling the user to
   * reload, never the bare code.
   */
  private captchaRequired(): UnauthorizedException {
    return new UnauthorizedException({
      statusCode: 401,
      code: 'CAPTCHA_REQUIRED',
      message: this.loginUsesTurnstile
        ? 'Too many failed sign-in attempts. Reload this page to complete the human check.'
        : 'CAPTCHA_REQUIRED',
    });
  }

  /**
   * Step 1 of the challenge an account must pass once it has
   * CAPTCHA_AFTER_CONSECUTIVE_FAILED failed sign-ins in a row (#419): is an
   * answer present at all? Nothing is spent here, so it runs before the
   * two-factor step and the user solves the check first, types a fresh code last.
   */
  private assertLoginChallengePresent(
    security: { captchaQuestion?: string | null; captchaAnswer?: string | null; captchaExpiresAt?: Date | null },
    captchaAnswer: string | undefined,
    turnstileToken: string | undefined,
  ): void {
    if (this.loginUsesTurnstile) {
      if (!turnstileToken?.trim()) throw this.captchaRequired();
      return;
    }
    const isExpired = !security.captchaExpiresAt || security.captchaExpiresAt.getTime() < Date.now();
    if (isExpired || !security.captchaQuestion || !security.captchaAnswer || !captchaAnswer?.trim()) {
      throw this.captchaRequired();
    }
  }

  /**
   * Step 2, right before the password check: verify and spend the answer.
   * Enforced here, never only in the browser: with Turnstile configured a
   * single-use token issued by the sign-in widget (action `login`); without it
   * (self-hosted, no keys) the arithmetic question, spent by a conditional
   * update so two requests cannot both use it. A missing or wrong answer is not
   * a password guess (the password is never checked), so it is never counted.
   */
  private async verifyLoginChallenge(
    normalizedEmail: string,
    captchaAnswer: string | undefined,
    turnstileToken: string | undefined,
    ip: string | undefined,
  ): Promise<void> {
    if (this.loginUsesTurnstile) {
      await this.turnstile!.assertHuman(turnstileToken, ip, 'sign-in');
      return;
    }
    const answer = (captchaAnswer ?? '').trim();
    const spent = await this.prisma.loginSecurityState.updateMany({
      where: { email: normalizedEmail, captchaAnswer: answer, captchaExpiresAt: { gt: new Date() } },
      data: { captchaQuestion: null, captchaAnswer: null, captchaExpiresAt: null },
    });
    if (spent.count === 1) return;
    // Wrong (or already spent): the question is spent too, the next try gets a new one.
    await this.prisma.loginSecurityState.updateMany({
      where: { email: normalizedEmail },
      data: { captchaQuestion: null, captchaAnswer: null, captchaExpiresAt: null },
    });
    throw new UnauthorizedException(authError.captchaInvalid());
  }

  /** How long one email's sign-in may hold the in-flight guard; it expires by itself after this. */
  private static readonly LOGIN_GUARD_TTL_SECONDS = 30;
  /** How long a request waits for a taken guard before answering 429 (well under the expiry). */
  private static readonly LOGIN_GUARD_WAIT_MS = 2500;
  /** A Redis call slower than this is given up on and the sign-in continues unguarded. */
  private static readonly LOGIN_GUARD_REDIS_TIMEOUT_MS = 500;
  private static readonly LOGIN_GUARD_RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`;

  /**
   * One password check per email at a time (#419). The guard (Redis SET NX EX)
   * covers only what must be serialised: the re-read of the counters that
   * decides, the Keycloak password check and the counter update. Everything
   * that can refuse a request without checking a password (account lookups,
   * the two-factor prompt, the human check) runs before it, so a flood of junk
   * challenge answers never holds it. A request that finds it taken polls with
   * jitter for up to LOGIN_GUARD_WAIT_MS, then gets a 429 and counts nothing.
   * The release is fired, not awaited; the key expires by itself if a pod dies.
   * Redis slow or down: after LOGIN_GUARD_REDIS_TIMEOUT_MS the sign-in goes on
   * unguarded (logged), so a Redis problem never stops people signing in.
   */
  private async acquireLoginGuard(normalizedEmail: string): Promise<(() => void) | null> {
    const key = `platform_login_inflight:${createHash('sha256').update(normalizedEmail).digest('hex')}`;
    const token = randomBytes(12).toString('hex');
    let client: ReturnType<RedisService['getClient']>;
    try {
      client = this.redis.getClient();
    } catch (err) {
      this.logger.warn(`Sign-in guard unavailable, continuing without it: ${(err as Error).message}`);
      return null;
    }
    const release = () => {
      // Only our own key: if it expired and another request took it, leave that one alone.
      void Promise.resolve()
        .then(() => client.eval(AuthService.LOGIN_GUARD_RELEASE, 1, key, token))
        .catch(() => undefined);
    };
    const deadline = Date.now() + AuthService.LOGIN_GUARD_WAIT_MS;
    for (;;) {
      const attempt = client.set(key, token, 'EX', AuthService.LOGIN_GUARD_TTL_SECONDS, 'NX');
      let timer: NodeJS.Timeout | undefined;
      let taken: unknown;
      try {
        taken = await Promise.race([
          attempt,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`no answer in ${AuthService.LOGIN_GUARD_REDIS_TIMEOUT_MS} ms`)),
              AuthService.LOGIN_GUARD_REDIS_TIMEOUT_MS,
            );
          }),
        ]);
      } catch (err) {
        // A SET that lands after we gave up must not leave a key nobody releases.
        Promise.resolve(attempt)
          .then((late) => {
            if (late === 'OK') release();
          })
          .catch(() => undefined);
        this.logger.warn(`Sign-in guard unavailable, continuing without it: ${(err as Error).message}`);
        return null;
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (taken === 'OK') return release;
      if (Date.now() >= deadline) {
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            code: 'SIGN_IN_IN_PROGRESS',
            message: 'Another sign-in for this account is in progress. Please wait a moment and try again.',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      await new Promise((r) => setTimeout(r, 80 + randomInt(0, 120)));
    }
  }

  /**
   * Admits one password check outside `login()`, under the same rules: refused while the account is locked, a human
   * check once `login()` would ask for one, and one check per email at a time. `open`: check the password, count the
   * outcome, then call `release`. `challenge`: no answer was given (nothing is counted). A wrong or expired answer
   * throws, as in `login()`.
   */
  async openPasswordCheck(
    email: string,
    answer: LoginChallengeAnswer,
  ): Promise<{ state: 'open'; release: () => void } | { state: 'locked' } | { state: 'challenge' }> {
    const read = async () => {
      const s = await this.prisma.loginSecurityState.findUnique({ where: { email } });
      return {
        row: s,
        locked: !!s?.lockedUntil && s.lockedUntil > new Date(),
        due: (s?.consecutiveFailed ?? 0) >= AuthService.CAPTCHA_AFTER_CONSECUTIVE_FAILED,
      };
    };
    const before = await read();
    if (before.locked) return { state: 'locked' };
    if (before.due) {
      try {
        this.assertLoginChallengePresent(before.row ?? {}, answer.captchaAnswer, answer.turnstileToken);
      } catch {
        return { state: 'challenge' };
      }
      await this.verifyLoginChallenge(email, answer.captchaAnswer, answer.turnstileToken, answer.ip);
    }
    const release = (await this.acquireLoginGuard(email)) ?? (() => undefined);
    try {
      // Decided again on what the check before this one left behind.
      const now = await read();
      if (!now.locked && (!now.due || before.due)) return { state: 'open', release };
      release();
      return { state: now.locked ? 'locked' : 'challenge' };
    } catch (err) {
      release();
      throw err;
    }
  }

  /** The human check that is due for this email, or null. A question replaces the one before it. */
  async loginChallenge(email: string): Promise<LoginChallenge | null> {
    const c = await this.getLoginCaptcha(email);
    if (!c.required) return null;
    return c.provider === 'turnstile' ? { provider: 'turnstile', siteKey: c.siteKey! } : { provider: 'question', question: c.question! };
  }

  async getLoginCaptcha(email: string | undefined): Promise<{
    required: boolean;
    provider?: 'turnstile' | 'question';
    siteKey?: string;
    question?: string;
    expiresInSeconds?: number;
  }> {
    const normalizedEmail = this.normalizeEmail(email ?? '');
    if (!normalizedEmail) {
      throw new BadRequestException(coded('EMAIL_REQUIRED', 'Email is required'));
    }

    // A read: asking whether a challenge is due must not create rows for any address sent here.
    const state = await this.prisma.loginSecurityState.findUnique({
      where: { email: normalizedEmail },
      select: { consecutiveFailed: true },
    });

    if ((state?.consecutiveFailed ?? 0) < AuthService.CAPTCHA_AFTER_CONSECUTIVE_FAILED) {
      return { required: false };
    }

    if (this.loginUsesTurnstile) {
      return { required: true, provider: 'turnstile', siteKey: this.turnstile!.siteKey! };
    }

    const captcha = this.generateCaptcha();
    const expiresAt = new Date(Date.now() + AuthService.CAPTCHA_TTL_MS);
    await this.prisma.loginSecurityState.update({
      where: { email: normalizedEmail },
      data: {
        captchaQuestion: captcha.question,
        captchaAnswer: captcha.answer,
        captchaExpiresAt: expiresAt,
      },
    });

    return {
      required: true,
      provider: 'question',
      question: captcha.question,
      expiresInSeconds: Math.floor(AuthService.CAPTCHA_TTL_MS / 1000),
    };
  }

  // Step 1: Validate email, store pending signup data in Redis, send OTP
  async initiateSignup(data: {
    email: string;
    password: string;
    firstName?: string;
    lastName?: string;
    planName?: string;
    acceptedTerms?: boolean;
    marketingConsent?: boolean;
    locale?: string | null;
  }) {
    this.ensureStrongPassword(data.password);
    // Reject a genuinely registered email BEFORE sending any OTP. Our DB is the
    // source of truth for completed signups. If the DB has no row but Keycloak
    // does, that Keycloak user is an orphan from a previously failed signup —
    // remove it so the email is usable again instead of blocking forever.
    await this.assertEmailAvailableForSignup(data.email);

    // Rate limit: one OTP request per 60 seconds per email
    const rateKey = `${this.SIGNUP_RATE_PREFIX}:${data.email}`;
    const rateLimited = await this.redis.get(rateKey);
    if (rateLimited) {
      throw new BadRequestException(authError.signupCodeTooSoon());
    }

    const otp = this.generateOtp();

    // A second request for an address with a pending sign-up replaces it and its code (the earlier
    // code stops working). When the password differs, the pending sign-up is marked contested: from
    // then on the code completes it only together with the password it was requested with, so the
    // owner of the mailbox cannot be handed an account that carries someone else's password.
    const earlierStr = await this.redis.get(`${this.SIGNUP_DATA_PREFIX}:${data.email}`);
    let contested = false;
    if (earlierStr) {
      try {
        const earlier = JSON.parse(earlierStr) as { password?: string; contested?: boolean };
        contested = !!earlier.contested || !sameSecret(String(earlier.password ?? ''), data.password);
      } catch {
        contested = true;
      }
    }

    // Store pending signup data (no Keycloak/Prisma records created yet)
    await this.redis.set(
      `${this.SIGNUP_DATA_PREFIX}:${data.email}`,
      JSON.stringify(contested ? { ...data, contested: true } : data),
      this.SIGNUP_OTP_TTL,
    );
    await this.redis.set(`${this.SIGNUP_OTP_PREFIX}:${data.email}`, otp, this.SIGNUP_OTP_TTL);
    await this.redis.set(rateKey, '1', this.SIGNUP_RATE_TTL);

    this.email.sendSignupVerifyEmail(data.email, otp, data.firstName, { locale: data.locale }).catch(() => {});

    return { message: 'Verification code sent to your email' };
  }

  // Step 2: Verify OTP and complete registration
  async verifySignupOtp(email: string, otp: string, password?: string) {
    const otpKey = `${this.SIGNUP_OTP_PREFIX}:${email}`;
    const dataKey = `${this.SIGNUP_DATA_PREFIX}:${email}`;
    const attemptsKey = `${this.SIGNUP_OTP_ATTEMPTS_PREFIX}:${email}`;
    const storedOtp = await this.redis.get(otpKey);
    if (!storedOtp) {
      throw new BadRequestException(authError.signupCodeExpired());
    }

    // Every check counts, so parallel guesses cannot slip past the cap. Past it the pending
    // sign-up is gone and the address waits for the window to end.
    const attempts = await this.redis.hit(attemptsKey, this.SIGNUP_OTP_TTL);
    const lockedOut = () =>
      new BadRequestException({
        code: 'SIGNUP_OTP_LOCKED',
        message: 'Too many wrong codes. Wait 10 minutes, then sign up again.',
      });
    if (attempts > AuthService.SIGNUP_OTP_MAX_ATTEMPTS) {
      await this.redis.del(otpKey);
      await this.redis.del(dataKey);
      throw lockedOut();
    }
    if (!sameSecret(storedOtp, String(otp ?? ''))) {
      if (attempts >= AuthService.SIGNUP_OTP_MAX_ATTEMPTS) {
        await this.redis.del(otpKey);
        await this.redis.del(dataKey);
        throw lockedOut();
      }
      throw new BadRequestException({ code: 'SIGNUP_OTP_INVALID', message: 'Invalid verification code' });
    }

    const signupDataStr = await this.redis.get(dataKey);
    if (!signupDataStr) {
      throw new BadRequestException(authError.signupSessionExpired());
    }
    const data = JSON.parse(signupDataStr) as {
      email: string;
      password: string;
      firstName?: string;
      lastName?: string;
      planName?: string;
      acceptedTerms?: boolean;
      marketingConsent?: boolean;
      locale?: string | null;
      contested?: boolean;
    };

    // The code proves the mailbox; the password proves this browser made the request the code
    // belongs to. A dashboard older than this check sends no password: accepted only while no
    // second request with another password has touched the pending sign-up.
    if (password !== undefined && password !== null) {
      if (!sameSecret(data.password, String(password))) {
        await this.redis.del(otpKey);
        await this.redis.del(dataKey);
        throw new BadRequestException(authError.signupReplaced());
      }
    } else if (data.contested) {
      throw new BadRequestException(authError.signupReloadRequired());
    }
    const { contested: _contested, ...signup } = data;
    void _contested;

    // Block only if a real (DB-backed) account exists; if it's a Keycloak orphan
    // from a prior failed signup, this clears it so creation below can proceed.
    try {
      await this.assertEmailAvailableForSignup(email);
    } catch (err) {
      await this.redis.del(`${this.SIGNUP_OTP_PREFIX}:${email}`);
      await this.redis.del(`${this.SIGNUP_DATA_PREFIX}:${email}`);
      throw err;
    }

    let keycloakId: string;
    try {
      // Keycloak requires a username — use email since it's already unique
      const consentAt = new Date().toISOString();
      keycloakId = await this.keycloak.createPlatformUser({
        ...signup,
        username: signup.email,
        ...(data.acceptedTerms
          ? { termsAcceptedAt: consentAt, termsVersion: TERMS_VERSION, privacyVersion: PRIVACY_VERSION }
          : {}),
        // Marketing consent is its own, optional choice: recorded only when the box was ticked.
        ...(data.marketingConsent === true
          ? { marketingConsentAt: consentAt, marketingConsentSource: 'signup_form' }
          : {}),
      });
    } catch (err: any) {
      // A 409 means a Keycloak user with this email/username already exists
      // (e.g. an orphan from a prior failed signup) — surface it as a conflict.
      const status = err?.response?.status ?? err?.responseData?.status;
      if (status === 409) {
        throw new ConflictException(authError.accountExists());
      }
      throw new InternalServerErrorException(coded('ACCOUNT_CREATE_FAILED', `Failed to create account: ${err.message}`, { reason: err.message }));
    }

    let user: { id: string };
    try {
      user = await this.prisma.user.create({
        data: {
          id: keycloakId,
          email: data.email,
          role: 'USER',
          ...(data.locale ? { locale: data.locale } : {}),
          // Marketing consent is recorded only when the separate, unticked box was ticked.
          ...(data.marketingConsent === true
            ? { marketingConsentAt: new Date(), marketingConsentSource: 'signup_form' }
            : {}),
        },
      });
    } catch (err: any) {
      // DB insert failed (e.g. the email already exists under another id). Don't
      // leave the just-created Keycloak user orphaned — roll it back.
      await this.keycloak.deletePlatformUser(keycloakId).catch(() => {});
      if (err?.code === 'P2002') {
        throw new ConflictException(authError.accountExists());
      }
      throw new InternalServerErrorException(coded('ACCOUNT_CREATE_FAILED', `Failed to create account: ${err.message}`, { reason: err.message }));
    }

    const displayName = data.firstName || data.email.split('@')[0];

    // The personal organization: row, OWNER membership, active pointer,
    // permission rows and the subscription (the chosen plan, or free).
    await this.organizations.ensurePersonalOrganization({
      userId: user.id,
      email: data.email,
      firstName: data.firstName,
      lastName: data.lastName,
      planName: data.planName,
    });

    // Clean up Redis keys
    await this.redis.del(`${this.SIGNUP_OTP_PREFIX}:${email}`);
    await this.redis.del(`${this.SIGNUP_DATA_PREFIX}:${email}`);
    await this.redis.del(`${this.SIGNUP_RATE_PREFIX}:${email}`);
    await this.redis.del(attemptsKey);

    this.email.sendWelcome(data.email, displayName, { userLocale: data.locale ?? null }).catch(() => {});

    const linkedCount = await this.linkEmailInvitesToUser(data.email, user.id);

    const tokens = await this.login(data.email, data.password);
    const selectedPlan = data.planName || 'free';
    return { ...tokens, hasPendingInvites: linkedCount > 0, selectedPlan };
  }

  // Resend OTP for a pending signup (rate-limited to once per 60 seconds)
  async resendSignupOtp(email: string) {
    const signupDataStr = await this.redis.get(`${this.SIGNUP_DATA_PREFIX}:${email}`);
    if (!signupDataStr) {
      throw new BadRequestException(authError.signupNotFound());
    }

    const rateKey = `${this.SIGNUP_RATE_PREFIX}:${email}`;
    const rateLimited = await this.redis.get(rateKey);
    if (rateLimited) {
      throw new BadRequestException(authError.signupCodeTooSoon());
    }

    const data = JSON.parse(signupDataStr) as { firstName?: string; locale?: string | null };
    const otp = this.generateOtp();

    // Overwrite OTP and refresh data TTL
    await this.redis.set(`${this.SIGNUP_OTP_PREFIX}:${email}`, otp, this.SIGNUP_OTP_TTL);
    await this.redis.set(`${this.SIGNUP_DATA_PREFIX}:${email}`, signupDataStr, this.SIGNUP_OTP_TTL);
    await this.redis.set(rateKey, '1', this.SIGNUP_RATE_TTL);

    this.email.sendSignupVerifyEmail(email, otp, data.firstName, { locale: data.locale }).catch(() => {});

    return { message: 'New verification code sent' };
  }

  private async linkEmailInvitesToUser(email: string, userId: string): Promise<number> {
    const pending = await this.prisma.teamInvite.findMany({
      where: { invitedEmail: email.toLowerCase(), status: 'PENDING', invitedUserId: null },
    });
    if (pending.length === 0) return 0;

    await this.prisma.teamInvite.updateMany({
      where: { id: { in: pending.map((i) => i.id) } },
      data: { invitedUserId: userId },
    });
    return pending.length;
  }

  private parseOAuthName(
    givenName?: string,
    familyName?: string,
    fullName?: string,
  ): { firstName: string | null; lastName: string | null } {
    return nameFromOAuthClaims(givenName, familyName, fullName);
  }

  async ensureUserProfile(
    sub: string,
    email: string,
    oauthName?: { givenName?: string; familyName?: string; name?: string },
  ) {
    const existing = await this.prisma.user.findUnique({ where: { id: sub } });

    if (existing) {
      // If the user exists but has no name yet, backfill from OAuth on each login
      if (oauthName && (!existing.firstName || !existing.lastName)) {
        const parsed = this.parseOAuthName(oauthName.givenName, oauthName.familyName, oauthName.name);
        if (parsed.firstName || parsed.lastName) {
          await this.prisma.user.update({
            where: { id: sub },
            data: {
              ...(parsed.firstName && !existing.firstName ? { firstName: parsed.firstName } : {}),
              ...(parsed.lastName && !existing.lastName ? { lastName: parsed.lastName } : {}),
            },
          });
        }
      }
      return existing;
    }

    try {
      const safeEmail = email || `${sub.slice(0, 8)}@basefyio.local`;
      const parsed = oauthName
        ? this.parseOAuthName(oauthName.givenName, oauthName.familyName, oauthName.name)
        : { firstName: null, lastName: null };

      const user = await this.prisma.user.create({
        data: {
          id: sub,
          email: safeEmail,
          role: 'USER',
          ...(parsed.firstName ? { firstName: parsed.firstName } : {}),
          ...(parsed.lastName ? { lastName: parsed.lastName } : {}),
        },
      });

      await this.organizations.ensurePersonalOrganization({
        userId: user.id,
        email: safeEmail,
        firstName: user.firstName,
        lastName: user.lastName,
      });

      return user;
    } catch (err: any) {
      const fallback = await this.prisma.user.findUnique({ where: { id: sub } });
      if (fallback) return fallback;
      throw err;
    }
  }

  /**
   * Every Keycloak call of one sign-in together is bounded (KEYCLOAK_SIGNIN_DEADLINE_MS, 12 s), so
   * the lookups before and after the grant cannot add up to a request that holds its slot for
   * longer than that.
   */
  async login(
    email: string,
    password: string,
    meta?: { ipAddress?: string; userAgent?: string },
    captchaAnswer?: string,
    totp?: string,
    turnstileToken?: string,
  ) {
    return withKeycloakDeadline(() => this.loginWithinDeadline(email, password, meta, captchaAnswer, totp, turnstileToken));
  }

  private async loginWithinDeadline(
    email: string,
    password: string,
    meta?: { ipAddress?: string; userAgent?: string },
    captchaAnswer?: string,
    totp?: string,
    turnstileToken?: string,
  ) {
    const normalizedEmail = this.normalizeEmail(email);
    // The two-factor fields ride on this one lookup: an account with no
    // authenticator and no team policy costs nothing more (pinned by
    // auth.service.login-regression.spec.ts).
    const existingUser = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true, mfaEnrolledAt: true },
    });
    // A pre-check only (the grant refuses a disabled or password-less account by itself): skipped
    // while the master admin circuit is not closed, and given the short optional timeout.
    if (existingUser && isKeycloakCircuitClosed('admin', 'master')) {
      try {
        // The two Keycloak lookups are independent, so they run together; the verdicts keep their old order
        // (inactive first, then social-only) and a failing lookup still lets the sign-in go on to Keycloak.
        const [enabledResult, methodsResult] = await withKeycloakCallOptions(
          { timeoutMs: keycloakResilienceSettings().optionalLookupMs },
          () =>
            Promise.allSettled([
              this.keycloak.getPlatformUserEnabledById(existingUser.id),
              this.keycloak.getPlatformUserSignInMethodsById(existingUser.id),
            ]),
        );
        if (enabledResult.status === 'rejected') throw enabledResult.reason;
        if (!enabledResult.value) {
          throw new UnauthorizedException(authError.inactive());
        }
        if (methodsResult.status === 'rejected') throw methodsResult.reason;
        const methods = methodsResult.value;
        if (methods.signOnMethod !== 'local') {
          throw new UnauthorizedException(authError.socialLoginOnly(methods.signOnMethod));
        }
      } catch (err) {
        if (err instanceof UnauthorizedException) {
          throw err;
        }
      }
    }
    // Unguarded read: decides what is asked of this request before any password is checked.
    // The decision is taken again under the guard (see below), so it is only a pre-check.
    const security = await this.prisma.loginSecurityState.upsert({
      where: { email: normalizedEmail },
      create: { email: normalizedEmail },
      update: {},
    });

    if (security.lockedUntil && security.lockedUntil > new Date()) {
      throw new UnauthorizedException(authError.locked(AuthService.MAX_FAILED_ATTEMPTS));
    }

    const keycloakUrl = this.config.get<string>('keycloak.url');
    const clientId = this.config.get<string>('keycloak.adminClientId');

    // Past the threshold an answer must be present before anything else is asked (nothing spent yet).
    const challengeDue = security.consecutiveFailed >= AuthService.CAPTCHA_AFTER_CONSECUTIVE_FAILED;
    if (challengeDue) this.assertLoginChallengePresent(security, captchaAnswer, turnstileToken);

    // resolveLoginMfa falls back to the stored mirror when Keycloak cannot be asked; the grant
    // itself enforces the factor either way.
    const mfaState: LoginMfaState = this.mfa
      ? await withKeycloakCallOptions({ timeoutMs: keycloakResilienceSettings().optionalLookupMs }, () =>
          this.mfa!.resolveLoginMfa(existingUser ? { ...existingUser, teamMembers: [] } : null),
        )
      : { hasOtp: false, required: false, requiredBy: [] };
    const code = totp?.replace(/\s+/g, '') || undefined;
    if (mfaState.hasOtp && !code) {
      // Asked before the grant so the missing code is not counted as a failed sign-in,
      // and before the challenge is verified so a single-use answer is not spent on this step.
      throw new UnauthorizedException({
        code: 'MFA_REQUIRED',
        message: 'Enter the 6-digit code from your authenticator app.',
      });
    }

    // Verified once, here, before the guard: a refused answer never holds it and is never counted.
    let challengePassed = false;
    if (challengeDue) {
      await this.verifyLoginChallenge(normalizedEmail, captchaAnswer, turnstileToken, meta?.ipAddress);
      challengePassed = true;
    }

    const tokenUrl = `${keycloakUrl}/realms/master/protocol/openid-connect/token`;
    const requestToken = async (username: string) => {
      const params = new URLSearchParams({
        grant_type: 'password',
        client_id: clientId!,
        username,
        password,
      });
      // Keycloak's direct-grant flow checks the code itself (Conditional OTP).
      if (code) params.set('totp', code);

      const { data } = await firstValueFrom(
        this.http.post(tokenUrl, params.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }),
      );
      return this.withFullClaims(
        data as {
          access_token: string;
          refresh_token: string;
          id_token?: string;
          expires_in: number;
          token_type: string;
        },
        clientId!,
      );
    };

    let data!: {
      access_token: string;
      refresh_token: string;
      id_token?: string;
      expires_in: number;
      token_type: string;
    };
    const release = await this.acquireLoginGuard(normalizedEmail);
    try {
      // Under the guard: decide again on the counters left by the previous check of this email.
      const current = await this.prisma.loginSecurityState.findUnique({
        where: { email: normalizedEmail },
        select: { consecutiveFailed: true, lockedUntil: true },
      });
      if (current?.lockedUntil && current.lockedUntil > new Date()) {
        throw new UnauthorizedException(authError.locked(AuthService.MAX_FAILED_ATTEMPTS));
      }
      if ((current?.consecutiveFailed ?? 0) >= AuthService.CAPTCHA_AFTER_CONSECUTIVE_FAILED && !challengePassed) {
        throw this.captchaRequired(); // became due while this request waited: nothing counted
      }

      try {
        try {
          data = await requestToken(email);
        } catch (grantErr) {
          // Keycloak did not answer (or answered 5xx): not a wrong password, so neither a 401 nor a counted failure.
          rethrowIfKeycloakDown(grantErr);
          const outcome = this.mfa
            ? await this.mfa.handleGrantError(grantErr, email, mfaState).catch((err) => {
                // An admin lookup that got no answer must not turn into "Invalid credentials".
                if (isKeycloakUnavailable(err)) throw err;
                return null;
              })
            : null;
          if (outcome?.kind === 'enrollment_required') throw this.mfaEnrollmentRequired(outcome.enrollUrl, mfaState);
          if (outcome?.kind !== 'retry') throw new UnauthorizedException(authError.invalidCredentials());
          try {
            data = await requestToken(email);
          } catch (retryErr) {
            rethrowIfKeycloakDown(retryErr);
            throw new UnauthorizedException(authError.invalidCredentials());
          }
        }

        if (this.mfa && existingUser) {
          // A member whose team requires two-factor and who has none yet gets no
          // tokens: they are sent to set it up (and Keycloak is told to insist).
          const outcome = await this.mfa.afterLoginSuccess(normalizedEmail, mfaState, {
            id: existingUser.id,
            email: normalizedEmail,
            mfaEnrolledAt: existingUser.mfaEnrolledAt ?? null,
          });
          if (outcome?.kind === 'enrollment_required') throw this.mfaEnrollmentRequired(outcome.enrollUrl, mfaState);
        }

        await this.prisma.loginSecurityState.update({
          where: { email: normalizedEmail },
          data: {
            failedAttempts: 0,
            consecutiveFailed: 0,
            lockedUntil: null,
            captchaQuestion: null,
            captchaAnswer: null,
            captchaExpiresAt: null,
          },
        });
      } catch (e) {
        // Not a failed sign-in: the password was right and a second factor is needed,
        // or Keycloak did not answer and the password was never checked.
        if (isMfaLoginSignal(e) || isKeycloakUnavailable(e)) throw e;
        const failure = await this.registerFailedLogin(normalizedEmail);
        if (failure.locked) {
          throw new UnauthorizedException(authError.lockedNow(AuthService.MAX_FAILED_ATTEMPTS));
        }
        if (failure.consecutiveFailed >= AuthService.CAPTCHA_AFTER_CONSECUTIVE_FAILED) {
          throw this.captchaRequired();
        }
        throw new UnauthorizedException(authError.invalidCredentials());
      }
    } finally {
      release?.();
    }

    // Signed in: the rest needs no guard.
    {
      const user = await this.prisma.user.findUnique({
        where: { email },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          notifySignIn: true,
          notifySignInNewDevice: true,
          lastLoginFingerprint: true,
          locale: true,
        },
      });
      const loginFingerprint = this.buildLoginFingerprint(meta);
      const isNewDevice =
        !!user?.lastLoginFingerprint && user.lastLoginFingerprint !== loginFingerprint;
      const shouldSendSignInEmail =
        !!user?.email &&
        (user.notifySignIn || (user.notifySignInNewDevice && isNewDevice));
      if (shouldSendSignInEmail) {
        this.email
          .sendSignInNotification(user.email, getDisplayName(user), {
            ...meta,
            isNewDevice,
          } as { ipAddress?: string; userAgent?: string }, { userLocale: user.locale })
          .catch(() => {});
      }
      if (user?.id) {
        // Bookkeeping only: the password is already verified, so a failed write must not fail the sign-in.
        try {
          await this.prisma.user.update({
            where: { id: user.id },
            data: {
              lastLoginFingerprint: loginFingerprint,
              lastLoginAt: new Date(),
            },
          });
        } catch (error) {
          this.logger.warn(`Could not record the last sign-in: ${(error as Error)?.message ?? error}`);
        }
      }

      // Skipped while the master admin circuit is not closed, with the short optional timeout.
      // When the answer is unknown (skipped or failed) the field is left out rather than sent as
      // false: the dashboard reads the profile on its next load, which asks again.
      const userId = this.decodeJwtSubject(data.access_token);
      const forcePasswordChange = await optionalKeycloakLookup<boolean | undefined>(
        'admin',
        'master',
        () =>
          userId
            ? this.keycloak.getPlatformUserForcePasswordChangeById(userId, normalizedEmail)
            : this.keycloak.getPlatformUserForcePasswordChangeByEmail(normalizedEmail),
        undefined,
      );

      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        idToken: data.id_token,
        expiresIn: data.expires_in,
        tokenType: data.token_type,
        ...(forcePasswordChange === undefined ? {} : { forcePasswordChange }),
      };
    }
  }

  /** 403 with where to set up the authenticator; the dashboard sends the user there. */
  private mfaEnrollmentRequired(enrollUrl: string, state: LoginMfaState): ForbiddenException {
    const teams = state.requiredBy.length ? state.requiredBy.join(', ') : 'your organization';
    return new ForbiddenException({
      code: 'MFA_ENROLLMENT_REQUIRED',
      message: `${teams} requires two-factor authentication. Set up an authenticator app to continue.`,
      details: { teams, enrollUrl, requiredBy: state.requiredBy },
    });
  }

  /**
   * Validate user password by attempting Keycloak authentication
   * Returns true if password is correct, false otherwise
   */
  private async validatePassword(email: string, password: string, totp?: string): Promise<boolean> {
    const keycloakUrl = this.config.get<string>('keycloak.url');
    const clientId = this.config.get<string>('keycloak.adminClientId');
    const tokenUrl = `${keycloakUrl}/realms/master/protocol/openid-connect/token`;

    const params = new URLSearchParams({
      grant_type: 'password',
      client_id: clientId!,
      username: email,
      password,
    });
    if (totp) params.set('totp', totp);

    try {
      await firstValueFrom(
        this.http.post(tokenUrl, params.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }),
      );
      return true;
    } catch (err) {
      rethrowIfKeycloakDown(err);
      return false;
    }
  }

  /**
   * Proves the person changing the password knows the current one (and the authenticator code when
   * the account has one). Failures answer 400 with a code, never 401, so the dashboard does not take
   * them for an expired session. At most PASSWORD_CHANGE_MAX_ATTEMPTS tries per window per account.
   */
  private async assertCurrentPassword(
    userId: string,
    email: string,
    proof: { currentPassword?: string; totp?: string },
  ): Promise<void> {
    const attemptsKey = `${AuthService.PASSWORD_CHANGE_ATTEMPTS_PREFIX}:${userId}`;
    const attempts = await this.redis.hit(attemptsKey, AuthService.PASSWORD_CHANGE_WINDOW_S);
    if (attempts > AuthService.PASSWORD_CHANGE_MAX_ATTEMPTS) {
      throw new HttpException(
        {
          code: 'PASSWORD_CHANGE_RATE_LIMITED',
          message: 'Too many attempts. Wait 15 minutes, then try again.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const currentPassword = proof.currentPassword ?? '';
    if (!currentPassword) {
      throw new BadRequestException({ code: 'CURRENT_PASSWORD_REQUIRED', message: 'Enter your current password.' });
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { mfaEnrolledAt: true } });
    const totp = (proof.totp ?? '').trim();
    if (user?.mfaEnrolledAt && !totp) {
      throw new BadRequestException({
        code: 'TOTP_REQUIRED',
        message: 'Enter the code from your authenticator app.',
      });
    }
    if (!(await this.validatePassword(email, currentPassword, totp || undefined))) {
      throw new BadRequestException({
        code: 'CURRENT_PASSWORD_INVALID',
        message: user?.mfaEnrolledAt
          ? 'Your current password or authenticator code is incorrect.'
          : 'Your current password is incorrect.',
        details: { factor: user?.mfaEnrolledAt ? 'password_or_code' : 'password' },
      });
    }
  }

  async changePassword(
    userId: string,
    email: string,
    newPassword: string,
    allowIdentityEdit = false,
    currentSessionId?: string,
    proof: { currentPassword?: string; totp?: string } = {},
  ) {
    this.ensureStrongPassword(newPassword);
    let methods: {
      authProvider: 'local' | 'google' | 'github';
      signOnMethod: 'local' | 'google' | 'github';
      linkedProviders: Array<'google' | 'github'>;
      hasPasswordAuth: boolean;
    } = {
      authProvider: 'local',
      signOnMethod: 'local',
      linkedProviders: [],
      hasPasswordAuth: true,
    };
    try {
      methods = await this.keycloak.getPlatformUserSignInMethodsById(userId);
    } catch {
      methods = {
        authProvider: 'local',
        signOnMethod: 'local',
        linkedProviders: [],
        hasPasswordAuth: true,
      };
    }
    if (methods.signOnMethod !== 'local') {
      throw new BadRequestException(authError.socialPasswordDisabled(methods.signOnMethod));
    }

    // An account with a password proves it first. Without one (signed up with Google or GitHub) the
    // first password is set on the session alone, as before. A password an administrator reset with
    // "change on next sign-in" is replaced here too, like completeForcedPasswordChange allows.
    if (methods.hasPasswordAuth !== false) {
      const forced = await this.keycloak
        .getPlatformUserForcePasswordChangeById(userId, email)
        .catch(() => false);
      if (!forced) await this.assertCurrentPassword(userId, email, proof);
    }

    try {
      await this.keycloak.resetPlatformUserPassword(userId, newPassword, email);
      await this.keycloak.clearPlatformUserForcePasswordChange(userId, email);
    } catch (err: any) {
      throw new InternalServerErrorException(coded('PASSWORD_CHANGE_FAILED', `Failed to change password: ${err.message}`, { reason: err.message }));
    }

    // Every other session ends, the CLI's included; the one that asked stays when it can.
    const sessions = await this.endSessionsAfterPasswordChange(userId, email, currentSessionId);
    return { message: 'Password changed successfully', ...sessions };
  }

  async completeForcedPasswordChange(userId: string, newPassword: string) {
    this.ensureStrongPassword(newPassword);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    const mustChangePassword = await this.keycloak.getPlatformUserForcePasswordChangeById(
      userId,
      user?.email,
    );
    if (!mustChangePassword) {
      throw new BadRequestException(authError.passwordChangeNotRequired());
    }

    try {
      await this.keycloak.resetPlatformUserPassword(userId, newPassword, user?.email);
      await this.keycloak.clearPlatformUserForcePasswordChange(userId, user?.email);
    } catch (err: any) {
      throw new InternalServerErrorException(
        coded('FORCED_PASSWORD_CHANGE_FAILED', `Failed to complete forced password change: ${err.message}`, { reason: err.message }),
      );
    }

    // The old password was set by someone else: every session ends, this one too.
    const sessions = await this.endSessionsAfterPasswordChange(userId, user?.email);
    return { message: 'Password changed successfully', ...sessions };
  }

  /**
   * After a dashboard password change or reset, end the account's sessions: all of them, or all
   * but `keepSessionId`. Offline sessions (the CLI's own) always end. Never fails the password
   * change: one retry, then an error log without tokens or session ids, and
   * `sessionsRevoked: false` so the page can point to "Sign out of all devices"; so does a phone
   * that could not be signed out. `currentSessionEnded` tells the page to sign its tab out.
   */
  private async endSessionsAfterPasswordChange(
    userId: string,
    email?: string,
    keepSessionId?: string,
  ): Promise<{ sessionsRevoked: boolean; currentSessionEnded: boolean }> {
    try {
      const { keptCurrent, devicesEnded } = await this.endSessionsAndDevices(userId, email, keepSessionId);
      return { sessionsRevoked: devicesEnded, currentSessionEnded: !keptCurrent };
    } catch (err: any) {
      const status = err?.response?.status ?? err?.status;
      this.logger.error(
        `Could not end the sessions of user ${userId} after a password change${status ? ` (status ${status})` : ''}`,
      );
      return { sessionsRevoked: false, currentSessionEnded: false };
    }
  }

  /**
   * Throws when the sessions of the account could not be ended. They are over when only a phone could not be signed
   * out: that is `devicesEnded: false`, logged for each phone.
   */
  private async endSessionsAndDevices(
    userId: string,
    email?: string,
    keepSessionId?: string,
  ): Promise<{ keptCurrent: boolean; devicesEnded: boolean }> {
    const devices = await this.signedInDevices(userId);
    const { keptCurrent, ended } = await this.endPlatformSessionsWithRetry(userId, email, keepSessionId);
    return { keptCurrent, devicesEnded: await this.retireMobileDevices(userId, devices, ended) };
  }

  private async endPlatformSessionsWithRetry(
    userId: string,
    email?: string,
    keepSessionId?: string,
  ): Promise<{ keptCurrent: boolean; ended: string[] }> {
    try {
      return await this.keycloak.endPlatformUserSessions(userId, { email, keepSessionId });
    } catch {
      return this.keycloak.endPlatformUserSessions(userId, { email, keepSessionId });
    }
  }

  /**
   * The phones of an account that are signed in, read before its sessions are ended: one that signs in meanwhile is not
   * among them and stays. `userId` is the basefyio or the Keycloak id. Never throws.
   */
  private async signedInDevices(userId: string): Promise<SignedInDevice[]> {
    try {
      return await this.prisma.device.findMany({
        where: { OR: [{ userId }, { keycloakUserId: userId }], revokedAt: null },
        select: { id: true, keycloakUserId: true, sessionId: true },
      });
    } catch (err: any) {
      this.logger.error(`Could not read the mobile devices of user ${userId}: ${err?.message ?? err}`);
      return [];
    }
  }

  /**
   * After the sessions of an account ended: its phones leave the device list and get no more push notifications, each
   * only when its own session is over. A phone whose session was not among `ended` (it belongs to another Keycloak
   * account of the same user, or the ending failed half-way) is signed out on its own. False when that failed for one:
   * it stays listed, so that it can be signed out there, without its push token. Never throws.
   */
  private async retireMobileDevices(userId: string, devices: SignedInDevice[], ended: string[]): Promise<boolean> {
    const noPush = { pushToken: null, pushTokenHash: null, pushEnvironment: null };
    const owner = { OR: [{ userId }, { keycloakUserId: userId }], revokedAt: null };
    const update = async (where: Record<string, unknown>, data: Record<string, unknown>) => {
      try {
        await this.prisma.device.updateMany({ where: { ...owner, ...where }, data: { ...data, ...noPush } });
      } catch (err: any) {
        this.logger.error(`Could not retire the mobile devices of user ${userId}: ${err?.message ?? err}`);
      }
    };
    if (ended.length) await update({ sessionId: { in: ended } }, { revokedAt: new Date() });
    let all = true;
    for (const { id, keycloakUserId, sessionId } of devices) {
      if (ended.includes(sessionId)) continue;
      try {
        await this.keycloak.endPlatformOfflineSession(keycloakUserId, sessionId);
        await update({ id, sessionId }, { revokedAt: new Date() });
      } catch (err: any) {
        all = false;
        this.logger.error(`Could not end the session of mobile device ${id} of user ${userId}: ${err?.message ?? err}`);
        await update({ id, sessionId }, {});
      }
    }
    return all;
  }

  /**
   * "Sign out of all devices": ends every session of the account, browser and CLI, this one
   * too. The caller then signs its own tab out, also when a phone could not be signed out
   * (`sessionsRevoked: false`): its session is over, and an error would leave the tab on it.
   */
  async signOutEverywhere(
    userId: string,
    email?: string,
  ): Promise<{ message: string; sessionsRevoked?: false; currentSessionEnded?: true }> {
    let devicesEnded: boolean;
    try {
      ({ devicesEnded } = await this.endSessionsAndDevices(userId, email));
    } catch (err: any) {
      const status = err?.response?.status ?? err?.status;
      this.logger.error(`Could not sign user ${userId} out of all devices${status ? ` (status ${status})` : ''}`);
      throw new ServiceUnavailableException(coded('SIGN_OUT_ALL_FAILED', 'We could not sign you out of all devices. Please try again.'));
    }
    if (!devicesEnded) {
      return { message: 'Signed out, but not on every mobile device', sessionsRevoked: false, currentSessionEnded: true };
    }
    return { message: 'Signed out of all devices' };
  }

  /**
   * Step 1 of CLI login: store state in Redis, redirect browser to the
   * admin-ui's /cli-authorize page. The user logs in there (if needed) and
   * grants or denies access — no Keycloak page is shown.
   */
  async startCliLogin(port: number, nonce: string): Promise<string> {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new BadRequestException('Invalid port');
    }
    // The CLI sends 32 random bytes as hex; nothing else is stored.
    if (typeof nonce !== 'string' || !CLI_NONCE_RE.test(nonce)) {
      throw new BadRequestException('Invalid nonce');
    }

    const stateId = randomBytes(16).toString('hex');
    await this.redis.set(
      `${this.CLI_LOGIN_STATE_PREFIX}:${stateId}`,
      JSON.stringify({ port, nonce }),
      this.CLI_LOGIN_STATE_TTL,
    );

    const appUrl = this.config.get<string>('appUrl');
    return `${appUrl}/cli-authorize?cli_state=${stateId}`;
  }

  /** Returns the loopback port stored in a CLI state entry (non-consuming). */
  async getCliStatePort(stateId: string): Promise<number> {
    const raw = await this.redis.get(`${this.CLI_LOGIN_STATE_PREFIX}:${stateId}`);
    if (!raw) throw new NotFoundException(authError.cliSessionExpired());
    const parsed = JSON.parse(raw) as { port: number };
    return parsed.port;
  }

  /**
   * Step 2 of CLI login: the user clicked Allow on /cli-authorize.
   * Consumes the state, stores the user's existing tokens under a one-time
   * exchange code, and returns { exchangeCode, port } to the frontend.
   */
  async authorizeCliAccess(
    stateId: string,
    accessToken: string,
    refreshToken: string,
  ): Promise<{ exchangeCode: string; port: number; offlineUrl?: string }> {
    const raw = await this.redis.getdel(`${this.CLI_LOGIN_STATE_PREFIX}:${stateId}`);
    if (!raw) throw new NotFoundException(authError.cliSessionExpired());
    const state = JSON.parse(raw) as { port: number; nonce: string };

    // The dashboard session's own tokens stay the fallback: the CLI gets them
    // when the offline round trip below is unavailable or fails.
    const exchangeCode = randomBytes(32).toString('hex');
    await this.redis.set(
      `${this.CLI_LOGIN_EXCHANGE_PREFIX}:${exchangeCode}`,
      JSON.stringify({
        accessToken,
        refreshToken,
        nonce: state.nonce,
        expiresIn: 300,
        tokenType: 'Bearer',
      }),
      this.CLI_LOGIN_EXCHANGE_TTL,
    );

    const offlineUrl = await this.startCliOfflineSession(exchangeCode, state.port, accessToken).catch((err: any) => {
      this.logger.warn(`CLI offline session not offered: ${err?.message ?? err}`);
      return null;
    });

    return offlineUrl ? { exchangeCode, port: state.port, offlineUrl } : { exchangeCode, port: state.port };
  }

  /**
   * The CLI's own session (#cli-offline-session). Sharing the dashboard
   * session meant a dashboard sign-out, or the dashboard session reaching its
   * 30-day cap, signed the CLI out too. Instead, the /cli-authorize page sends
   * the browser once through Keycloak with prompt=none and scope offline_access:
   * with the user's Keycloak browser session it returns at once with a code
   * (PKCE, verifier kept here), and the code becomes an offline session that
   * lives on its own (30 days idle, refreshed on every use). Without a Keycloak
   * browser session (password sign-in on the dashboard) Keycloak answers
   * login_required and the CLI gets the dashboard tokens exactly as before.
   *
   * Returns the Keycloak URL for the browser, or null when switched off.
   */
  private async startCliOfflineSession(
    exchangeCode: string,
    port: number,
    dashboardAccessToken: string,
  ): Promise<string | null> {
    if (this.config.get<boolean>('cliOfflineSessions') === false) return null;
    const sub = this.decodeJwtSubject(dashboardAccessToken);
    if (!sub) return null;

    const attemptId = randomBytes(16).toString('hex');
    const pkceVerifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(pkceVerifier).digest('base64url');
    await this.redis.set(
      `${this.CLI_OFFLINE_ATTEMPT_PREFIX}:${attemptId}`,
      JSON.stringify({ exchangeCode, port, sub, pkceVerifier }),
      this.CLI_LOGIN_EXCHANGE_TTL,
    );

    const keycloakPublicUrl =
      this.config.get<string>('keycloak.publicUrl') || this.config.get<string>('keycloak.url');
    const publicApiUrl = this.config.get<string>('publicApiUrl');
    const params = new URLSearchParams({
      client_id: this.keycloak.getPlatformOAuthClientId(),
      response_type: 'code',
      scope: 'openid email profile offline_access',
      redirect_uri: `${publicApiUrl}/api/auth/oauth/callback`,
      state: attemptId,
      prompt: 'none',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    return `${keycloakPublicUrl}/realms/master/protocol/openid-connect/auth?${params.toString()}`;
  }

  /** The loopback URL that hands the CLI its one-time code. */
  private cliLoopbackUrl(port: number, exchangeCode: string): string {
    return `http://127.0.0.1:${port}/callback?code=${encodeURIComponent(exchangeCode)}`;
  }

  /**
   * Keycloak came back to the OAuth callback without a code for an offline
   * attempt (login_required, consent_required, ...): consume the attempt.
   * After login_required (a dashboard password sign-in leaves no Keycloak
   * browser session) the browser goes back to /cli-authorize, which offers an
   * optional password confirmation for a separate CLI session; every other
   * case sends the browser to the CLI with the dashboard-session code.
   */
  async resolveCliOfflineFallback(attemptId: string, error?: string): Promise<string | null> {
    if (!attemptId) return null;
    const raw = await this.redis.getdel(`${this.CLI_OFFLINE_ATTEMPT_PREFIX}:${attemptId}`);
    if (!raw) return null;
    const attempt = JSON.parse(raw) as { exchangeCode: string; port: number; sub: string };
    const loopback = this.cliLoopbackUrl(attempt.port, attempt.exchangeCode);
    if (error !== 'login_required' || this.config.get<boolean>('cliOfflinePasswordConfirm') === false) {
      return loopback;
    }
    try {
      // The password step takes longer than the 60-second code window: the
      // dashboard-session code is kept (same nonce) for the length of the step.
      const exchangeKey = `${this.CLI_LOGIN_EXCHANGE_PREFIX}:${attempt.exchangeCode}`;
      const stored = await this.redis.get(exchangeKey);
      if (!stored) return loopback;
      await this.redis.set(exchangeKey, stored, this.CLI_OFFLINE_PASSWORD_TTL);
      const confirmId = randomBytes(16).toString('hex');
      await this.redis.set(
        `${this.CLI_OFFLINE_PASSWORD_PREFIX}:${confirmId}`,
        JSON.stringify({ exchangeCode: attempt.exchangeCode, port: attempt.port, sub: attempt.sub, tries: 0 }),
        this.CLI_OFFLINE_PASSWORD_TTL,
      );
      const appUrl = this.config.get<string>('appUrl') || 'http://localhost:3000';
      return `${appUrl.replace(/\/+$/, '')}/cli-authorize?cli_password=${confirmId}`;
    } catch (err: any) {
      this.logger.warn(`CLI password confirmation not offered (${err?.message ?? err})`);
      return loopback;
    }
  }

  /**
   * Keycloak came back with a code for an offline attempt: turn it into
   * tokens and, when they are an offline session of the same user, put them
   * under the CLI's one-time code in place of the dashboard tokens. Anything
   * else leaves the dashboard tokens in place. Never logs a token.
   */
  private async completeCliOfflineSession(
    code: string,
    attempt: { exchangeCode: string; port: number; sub: string; pkceVerifier: string },
  ): Promise<string> {
    const fallback = this.cliLoopbackUrl(attempt.port, attempt.exchangeCode);
    const keycloakUrl = this.config.get<string>('keycloak.url');
    const publicApiUrl = this.config.get<string>('publicApiUrl');
    const tokenUrl = `${keycloakUrl}/realms/master/protocol/openid-connect/token`;

    let data: { access_token: string; refresh_token: string; id_token?: string; expires_in: number; token_type?: string };
    try {
      const res = await firstValueFrom(
        this.http.post(
          tokenUrl,
          new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: this.keycloak.getPlatformOAuthClientId(),
            code,
            redirect_uri: `${publicApiUrl}/api/auth/oauth/callback`,
            code_verifier: attempt.pkceVerifier,
          }).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        ),
      );
      data = res.data;
    } catch (err: any) {
      const reason = err?.response?.data?.error || err?.response?.status || err?.message || 'unknown';
      this.logger.warn(`CLI offline session: code exchange failed (${reason}); using the dashboard session`);
      return fallback;
    }

    const isOffline = this.decodeJwtClaim(data?.refresh_token, 'typ') === 'Offline';
    const sameUser = this.decodeJwtSubject(data?.access_token ?? '') === attempt.sub;
    if (!isOffline || !sameUser) {
      this.logger.warn(
        `CLI offline session: ${!sameUser ? 'Keycloak browser session belongs to another user' : 'Keycloak issued no offline token'}; using the dashboard session`,
      );
      // Only an offline session is ours to end; an online one is the
      // browser's Keycloak session, which a logout here would end too.
      if (isOffline) await this.revokeKeycloakRefreshToken(data.refresh_token);
      return fallback;
    }

    return this.storeCliOfflineTokens(attempt.exchangeCode, attempt.port, data, this.keycloak.getPlatformOAuthClientId());
  }

  /**
   * Puts an accepted offline session under the CLI's one-time code (keeping
   * the CLI's nonce) and returns where the browser goes next.
   */
  private async storeCliOfflineTokens(
    exchangeCode: string,
    port: number,
    data: { access_token: string; refresh_token: string; id_token?: string; expires_in: number; token_type?: string },
    clientId: string,
  ): Promise<string> {
    const exchangeKey = `${this.CLI_LOGIN_EXCHANGE_PREFIX}:${exchangeCode}`;
    const storedRaw = await this.redis.getdel(exchangeKey);
    if (!storedRaw) {
      // The one-time code expired meanwhile; the CLI cannot use either session.
      await this.revokeKeycloakRefreshToken(data.refresh_token, clientId);
      return `http://127.0.0.1:${port}/callback?error=${encodeURIComponent('The login request expired')}`;
    }
    const stored = JSON.parse(storedRaw) as { nonce: string };
    await this.redis.set(
      exchangeKey,
      JSON.stringify({
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        idToken: data.id_token,
        expiresIn: data.expires_in,
        tokenType: data.token_type || 'Bearer',
        nonce: stored.nonce,
      }),
      this.CLI_LOGIN_EXCHANGE_TTL,
    );
    return this.cliLoopbackUrl(port, exchangeCode);
  }

  /** A pending password confirmation of this user, or 404 (no difference between missing and foreign). */
  private async readCliPasswordConfirm(confirmId: string, sub: string) {
    const raw = confirmId ? await this.redis.get(`${this.CLI_OFFLINE_PASSWORD_PREFIX}:${confirmId}`) : null;
    if (!raw) throw new NotFoundException(authError.cliSessionExpired());
    const rec = JSON.parse(raw) as { exchangeCode: string; port: number; sub: string; tries: number };
    if (!sub || rec.sub !== sub) throw new NotFoundException(authError.cliSessionExpired());
    return rec;
  }

  /** Ends a password confirmation: the CLI gets the dashboard session, as before. */
  private async finishCliPasswordWithShared(confirmId: string, rec: { exchangeCode: string; port: number }) {
    await this.redis.del(`${this.CLI_OFFLINE_PASSWORD_PREFIX}:${confirmId}`);
    return { redirectUrl: this.cliLoopbackUrl(rec.port, rec.exchangeCode), session: 'shared' as const };
  }

  /**
   * Whether a password can make the CLI's own session: an account with a
   * password, no authenticator app (those keep the shared session; Keycloak's
   * direct grant would need the code), and not locked or at the captcha
   * threshold of the dashboard sign-in. Returns the sign-in e-mail when it can.
   */
  private async cliPasswordEligibleEmail(sub: string): Promise<string | null> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: sub },
        select: { id: true, email: true, mfaEnrolledAt: true },
      });
      if (!user?.email) return null;
      const methods = await this.keycloak.getPlatformUserSignInMethodsById(sub);
      if (!methods?.hasPasswordAuth) return null;
      if (this.mfa) {
        const mfa = await this.mfa.resolveLoginMfa({
          id: user.id,
          mfaEnrolledAt: user.mfaEnrolledAt ?? null,
          teamMembers: [],
        });
        if (mfa.hasOtp || mfa.required) return null;
      } else if (user.mfaEnrolledAt) {
        return null;
      }
      const email = this.normalizeEmail(user.email);
      const security = await this.prisma.loginSecurityState.findUnique({
        where: { email },
        select: { lockedUntil: true, consecutiveFailed: true },
      });
      if (security?.lockedUntil && security.lockedUntil > new Date()) return null;
      if ((security?.consecutiveFailed ?? 0) >= AuthService.CAPTCHA_AFTER_CONSECUTIVE_FAILED) return null;
      return email;
    } catch {
      return null;
    }
  }

  /** /cli-authorize?cli_password=…: may this user confirm a password here? */
  async getCliPasswordConfirm(confirmId: string, sub: string): Promise<{ eligible: boolean }> {
    await this.readCliPasswordConfirm(confirmId, sub);
    return { eligible: !!(await this.cliPasswordEligibleEmail(sub)) };
  }

  /** "Skip: use the shared session". */
  async skipCliPasswordConfirm(confirmId: string, sub: string) {
    const rec = await this.readCliPasswordConfirm(confirmId, sub);
    return this.finishCliPasswordWithShared(confirmId, rec);
  }

  /**
   * The user typed the dashboard password to give the CLI a session of its
   * own: a password grant on the dashboard sign-in's client (admin-cli) with
   * scope offline_access. Accepted only as an offline session of the same
   * user. A wrong password counts as a failed sign-in and may be retried up to
   * three tries in all; anything else gives the CLI the shared session. Never
   * logs the password or a token.
   */
  async confirmCliPassword(
    confirmId: string,
    sub: string,
    password: string,
  ): Promise<{ redirectUrl: string; session: 'offline' | 'shared' }> {
    const rec = await this.readCliPasswordConfirm(confirmId, sub);

    // Per user, on top of the per-IP limit on the route.
    const hits = Number(
      await this.redis
        .getClient()
        .eval(COUNT_HIT, 1, `rl:cli-password:${sub}`, String(AuthService.CLI_PASSWORD_USER_WINDOW_S)),
    );
    if (hits > AuthService.CLI_PASSWORD_USER_MAX) {
      throw rateLimited('Too many attempts. Please try again later.', await windowLeft(this.redis.getClient(), `rl:cli-password:${sub}`));
    }

    const email = await this.cliPasswordEligibleEmail(sub);
    if (!email || !password) return this.finishCliPasswordWithShared(confirmId, rec);

    const keycloakUrl = this.config.get<string>('keycloak.url');
    const clientId = this.config.get<string>('keycloak.adminClientId')!;
    let data: { access_token: string; refresh_token: string; id_token?: string; expires_in: number; token_type?: string };
    try {
      const res = await firstValueFrom(
        this.http.post(
          `${keycloakUrl}/realms/master/protocol/openid-connect/token`,
          new URLSearchParams({
            grant_type: 'password',
            client_id: clientId,
            username: email,
            password,
            scope: 'openid email profile offline_access',
          }).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        ),
      );
      data = await this.withFullClaims(res.data, clientId);
    } catch (err: any) {
      const status = err?.response?.status;
      const kcError = err?.response?.data?.error;
      const description = String(err?.response?.data?.error_description ?? '');
      if (status === 401 && kcError === 'invalid_grant' && /invalid user credentials/i.test(description)) {
        await this.registerFailedLogin(email).catch(() => undefined);
        const tries = (rec.tries ?? 0) + 1;
        if (tries >= AuthService.CLI_PASSWORD_MAX_TRIES) return this.finishCliPasswordWithShared(confirmId, rec);
        await this.redis.set(
          `${this.CLI_OFFLINE_PASSWORD_PREFIX}:${confirmId}`,
          JSON.stringify({ ...rec, tries }),
          this.CLI_OFFLINE_PASSWORD_TTL,
        );
        // 400, not 401: the dashboard answers a 401 by refreshing its session
        // and sending the request again, which would spend a second try.
        throw new BadRequestException({
          code: 'CLI_PASSWORD_INVALID',
          message: 'Wrong password.',
          details: { triesLeft: AuthService.CLI_PASSWORD_MAX_TRIES - tries },
        });
      }
      // Required actions, a second factor Keycloak asks for, offline access
      // not allowed, Keycloak down: the shared session, as before.
      this.logger.warn(
        `CLI password session: grant refused (${kcError || status || err?.message}); using the dashboard session`,
      );
      return this.finishCliPasswordWithShared(confirmId, rec);
    }

    const isOffline = this.decodeJwtClaim(data?.refresh_token, 'typ') === 'Offline';
    const sameUser = this.decodeJwtSubject(data?.access_token ?? '') === sub;
    if (!isOffline || !sameUser) {
      this.logger.warn(
        `CLI password session: ${!sameUser ? 'token of another user' : 'Keycloak issued no offline token'}; using the dashboard session`,
      );
      // This grant made a session of its own (not the dashboard's): end it either way.
      await this.revokeKeycloakRefreshToken(data.refresh_token, clientId);
      return this.finishCliPasswordWithShared(confirmId, rec);
    }

    await this.redis.del(`${this.CLI_OFFLINE_PASSWORD_PREFIX}:${confirmId}`);
    await this.prisma.loginSecurityState
      .update({ where: { email }, data: { failedAttempts: 0, consecutiveFailed: 0, lockedUntil: null } })
      .catch(() => undefined);
    const redirectUrl = await this.storeCliOfflineTokens(rec.exchangeCode, rec.port, data, clientId);
    return { redirectUrl, session: redirectUrl.includes('?code=') ? 'offline' : 'shared' };
  }

  /** Ends the Keycloak session a refresh token belongs to (best effort). */
  private async revokeKeycloakRefreshToken(refreshToken: string, clientId?: string): Promise<void> {
    const keycloakUrl = this.config.get<string>('keycloak.url');
    try {
      await firstValueFrom(
        this.http.post(
          `${keycloakUrl}/realms/master/protocol/openid-connect/logout`,
          new URLSearchParams({
            client_id: clientId || this.keycloak.getPlatformOAuthClientId(),
            refresh_token: refreshToken,
          }).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        ),
      );
    } catch {
      // Best effort: an unused offline session expires after its idle timeout.
    }
  }

  private decodeJwtClaim(token: string | undefined, claim: string): unknown {
    try {
      const [, payload] = (token ?? '').split('.');
      if (!payload) return undefined;
      return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))?.[claim];
    } catch {
      return undefined;
    }
  }

  /**
   * Used by the error path in oauthCallback to detect a CLI flow and get the loopback port.
   * Atomically consumes the state so it cannot be replayed.
   */
  async resolveCliState(stateId: string): Promise<{ port: number } | null> {
    const raw = await this.redis.getdel(`${this.CLI_LOGIN_STATE_PREFIX}:${stateId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { port: number; nonce: string; pkceVerifier: string };
    return { port: parsed.port };
  }

  /** Step 3 of CLI login: consume the one-time exchange code and return real tokens. */
  async exchangeCliCode(code: string, nonce: string) {
    const raw = await this.redis.getdel(`${this.CLI_LOGIN_EXCHANGE_PREFIX}:${code}`);
    if (!raw) {
      // Generic 404 — don't leak whether the code was expired, consumed, or never existed
      throw new NotFoundException();
    }

    const stored = JSON.parse(raw) as {
      accessToken: string;
      refreshToken: string;
      idToken: string;
      expiresIn: number;
      tokenType: string;
      nonce: string;
    };

    // Nonce check defends against a different CLI process on the same machine replaying the code
    if (stored.nonce !== nonce) {
      throw new NotFoundException();
    }

    return {
      accessToken: stored.accessToken,
      refreshToken: stored.refreshToken,
      idToken: stored.idToken,
      expiresIn: stored.expiresIn,
      tokenType: stored.tokenType,
    };
  }

  async getOAuthRedirectUrl(provider: string, redirectTo?: string) {
    const keycloakUrl = this.config.get<string>('keycloak.publicUrl');
    const publicApiUrl = this.config.get<string>('publicApiUrl');
    const platformClientId = this.keycloak.getPlatformOAuthClientId();
    const callbackUrl = `${publicApiUrl}/api/auth/oauth/callback`;

    // The return address is checked here and again in the callback, and is
    // signed into the state, so Keycloak (which echoes state unchanged) cannot
    // be handed one that sends the tokens elsewhere.
    const safe = safeReturnUrl(redirectTo, platformReturnOrigins(this.config.get<string>('appUrl')));
    const state = encodeOAuthState({ redirectTo: safe ? safe.toString() : '/' });

    const authUrl = `${keycloakUrl}/realms/master/protocol/openid-connect/auth`;
    // Brokered IdPs: the provider shows its account picker and asks again. These
    // prompts alone do not stop Keycloak's "already authenticated as different
    // user" page: the leftover Keycloak browser session is ended first by the
    // silent hop below (KeycloakSsoResetService).
    const socialIdps = new Set([
      'google',
      'github',
      'microsoft',
      'apple',
      'gitlab',
      'linkedin',
      'facebook',
      'twitter',
    ]);
    const params = new URLSearchParams({
      client_id: platformClientId,
      response_type: 'code',
      scope: 'openid email profile',
      redirect_uri: callbackUrl,
      state,
      kc_idp_hint: provider,
      ...(socialIdps.has(provider)
        ? { prompt: 'select_account login', max_age: '0' }
        : {}),
    });

    const loginUrl = `${authUrl}?${params.toString()}`;
    return { url: this.ssoReset ? await this.ssoReset.wrap(loginUrl) : loginUrl, provider };
  }

  /**
   * The silent Keycloak SSO reset hop came back to the OAuth callback (with a
   * code, or with an error such as login_required): where the browser goes
   * next. Never a sign-in of its own.
   */
  async continueAfterSsoReset(state: string, code?: string): Promise<string> {
    if (this.ssoReset) return this.ssoReset.complete(state, code);
    const appUrl = (this.config.get<string>('appUrl') || 'http://localhost:3000').replace(/\/+$/, '');
    return `${appUrl}/login`;
  }

  async handleOAuthCallback(code: string, state: string) {
    const keycloakUrl = this.config.get<string>('keycloak.url');
    const publicApiUrl = this.config.get<string>('publicApiUrl');
    const platformClientId = this.keycloak.getPlatformOAuthClientId();
    const callbackUrl = `${publicApiUrl}/api/auth/oauth/callback`;

    const tokenUrl = `${keycloakUrl}/realms/master/protocol/openid-connect/token`;

    // A code from the SSO reset hop belongs to whoever held the Keycloak
    // browser session: it must never sign anyone in (the controller routes the
    // hop to continueAfterSsoReset before this point).
    if (isKeycloakSsoResetState(state)) {
      throw new InternalServerErrorException(coded('OAUTH_FAILED', 'OAuth authentication failed'));
    }

    // The CLI's own offline session: the prompt=none round trip from /cli-authorize
    const offlineAttemptRaw = state
      ? await this.redis.getdel(`${this.CLI_OFFLINE_ATTEMPT_PREFIX}:${state}`)
      : null;
    if (offlineAttemptRaw) {
      const attempt = JSON.parse(offlineAttemptRaw) as {
        exchangeCode: string;
        port: number;
        sub: string;
        pkceVerifier: string;
      };
      try {
        return { cliRedirectUrl: await this.completeCliOfflineSession(code, attempt) };
      } catch (err: any) {
        this.logger.warn(`CLI offline session failed (${err?.message ?? err}); using the dashboard session`);
        return { cliRedirectUrl: this.cliLoopbackUrl(attempt.port, attempt.exchangeCode) };
      }
    }

    // A /cli-authorize state that comes back through the OAuth callback. No flow
    // sends one here any more: the CLI login hands over the dashboard session in
    // authorizeCliAccess, and its offline round trip has its own state (above).
    // Such a state holds no PKCE verifier, so there is no code to exchange; the
    // state is consumed and the CLI's loopback gets an error at once instead of
    // waiting for its timeout.
    const cliStateRaw = state ? await this.redis.getdel(`${this.CLI_LOGIN_STATE_PREFIX}:${state}`) : null;
    if (cliStateRaw) {
      let port: unknown;
      try {
        port = (JSON.parse(cliStateRaw) as { port?: unknown }).port;
      } catch {
        port = undefined;
      }
      if (Number.isInteger(port) && (port as number) >= 1024 && (port as number) <= 65535) {
        return {
          cliRedirectUrl: `http://127.0.0.1:${port}/callback?error=${encodeURIComponent('Authentication failed')}`,
        };
      }
    }

    // Standard web OAuth flow: a signed state carries the return address. An
    // unsigned, forged or expired state does not fail the sign-in; nothing in
    // it is trusted and the callback returns to the default page.
    const stateData = decodeOAuthState(state);
    const redirectTo = stateData?.redirectTo;
    const enrolmentReturn = stateData?.mfaEnroll === true;

    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: platformClientId,
      code,
      redirect_uri: callbackUrl,
    });

    try {
      const { data } = await firstValueFrom(
        this.http.post(tokenUrl, params.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }),
      );

      // Social sign-in and the return from authenticator setup: a member whose
      // team requires two-factor and who has none yet is sent to set it up
      // instead of getting tokens. The return from setup records the new factor.
      const userId = this.decodeJwtSubject(data.access_token);
      if (this.mfa && userId) {
        const gate = await this.mfa.checkBrowserSignIn(userId, enrolmentReturn).catch((err: any) => {
          this.logger.warn(`Two-factor check after OAuth sign-in failed for ${userId}: ${err?.message ?? err}`);
          return null;
        });
        if (gate) return { mfaEnrollUrl: gate.enrollUrl };
      }

      this.touchLastLogin(data.access_token);
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        idToken: data.id_token,
        expiresIn: data.expires_in,
        tokenType: data.token_type,
        redirectTo,
      };
    } catch (err: any) {
      rethrowIfKeycloakDown(err);
      throw new InternalServerErrorException(coded('OAUTH_FAILED', 'OAuth authentication failed'));
    }
  }

  /** The `azp` (issuing client) of a refresh token, or null when unreadable. Only orders the attempts; never trusted. */
  static refreshTokenClient(token: string): string | null {
    try {
      const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
      return typeof payload?.azp === 'string' ? payload.azp : null;
    } catch {
      return null;
    }
  }

  /**
   * An upgrade to Keycloak 26 switches the sign-in client to lightweight access tokens, which carry no
   * `sub` and no `email`; every guarded route reads both. Such a token means the setting is on: it is
   * switched back and the session is refreshed once, so the person signs in on the first try. Every other token
   * passes untouched, and a failed repair returns what Keycloak sent.
   */
  private async withFullClaims<T extends { access_token: string; refresh_token: string }>(data: T, clientId: string): Promise<T> {
    if (!AuthService.isTokenWithoutSubject(data?.access_token) || !data.refresh_token) return data;
    try {
      await this.keycloak.ensureFullSignInTokens();
      const { data: renewed } = await firstValueFrom(
        this.http.post(
          `${this.config.get<string>('keycloak.url')}/realms/master/protocol/openid-connect/token`,
          new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: data.refresh_token }).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        ),
      );
      return renewed?.access_token && renewed?.refresh_token ? (renewed as T) : data;
    } catch (err: any) {
      this.logger.warn(`Sign-in token without a subject could not be renewed: ${String(err?.message ?? err).slice(0, 160)}`);
      return data;
    }
  }

  /** A readable JWT that names no subject; anything that cannot be read is not judged here. */
  private static isTokenWithoutSubject(token: string | undefined): boolean {
    try {
      const claims = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
      return !!claims && typeof claims === 'object' && typeof claims.exp === 'number' && !claims.sub;
    } catch {
      return false;
    }
  }

  async refresh(refreshToken: string) {
    const keycloakUrl = this.config.get<string>('keycloak.url');
    const tokenUrl = `${keycloakUrl}/realms/master/protocol/openid-connect/token`;
    const platformClientId = this.keycloak.getPlatformOAuthClientId();
    const adminClientId = this.config.get<string>('keycloak.adminClientId')!;

    const tryRefresh = async (clientId: string) => {
      const params = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken,
      });
      const { data } = await firstValueFrom(
        this.http.post(tokenUrl, params.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }),
      );
      return this.withFullClaims(
        data as {
          access_token: string;
          refresh_token: string;
          id_token?: string;
          expires_in: number;
        },
        clientId,
      );
    };

    // A refresh token is only valid for the client that issued it (its `azp` claim):
    // password logins use the admin client, OAuth logins the platform client. Try the
    // issuing client first so the common case is one Keycloak round trip instead of a
    // rejected attempt (logged as REFRESH_TOKEN_ERROR) followed by a second one. The
    // claim only picks the order; Keycloak still validates the token and the other
    // client stays as the fallback.
    const [firstClient, secondClient] =
      AuthService.refreshTokenClient(refreshToken) === adminClientId
        ? [adminClientId, platformClientId]
        : [platformClientId, adminClientId];

    try {
      const data = await tryRefresh(firstClient);
      this.touchLastLogin(data.access_token);
      return {
        accessToken: data.access_token,
        refreshToken: data.refresh_token,
        idToken: data.id_token,
        expiresIn: data.expires_in,
      };
    } catch (err) {
      // A Keycloak that did not answer says nothing about the token: 503, so the
      // dashboard keeps its session and retries instead of signing the user out.
      rethrowIfKeycloakDown(err);
      try {
        const data = await tryRefresh(secondClient);
        this.touchLastLogin(data.access_token);
        return {
          accessToken: data.access_token,
          refreshToken: data.refresh_token,
          idToken: data.id_token,
          expiresIn: data.expires_in,
        };
      } catch (fallbackErr) {
        rethrowIfKeycloakDown(fallbackErr);
        throw new UnauthorizedException(coded('REFRESH_TOKEN_INVALID', 'Invalid or expired refresh token'));
      }
    }
  }

  /** Lazily built: verifies the bearer a sign-out carries against the master realm's keys. */
  private signOutKeyLookup?: SigningKeyLookup;

  private platformSigningKeys(): SigningKeyLookup {
    if (!this.signOutKeyLookup) {
      this.signOutKeyLookup = jwksSigningKeyLookup(platformJwksUri(this.config.get<string>('keycloak.url')));
    }
    return this.signOutKeyLookup;
  }

  /**
   * Record signed-out dashboard sessions so JwtStrategy refuses their access tokens on every pod
   * at once (one Redis GET per request, no in-process cache). True when written; a Redis failure
   * is logged (never the token) and the sign-out goes on.
   */
  private async recordSignedOutSessions(sids: string[]): Promise<boolean> {
    if (!sids.length || !this.redis) return false;
    try {
      // The realm lifetime is not read here (that is a Keycloak call, and this record must not
      // wait for Keycloak): the fallback outlives any dashboard access-token lifetime.
      await recordEndedPlatformSessions(this.redis.durable(), sids, platformRevocationTtlSeconds([]));
      return true;
    } catch (err: any) {
      this.logger.error(
        `Could not record a signed-out dashboard session; its access tokens stay valid until they expire (${err?.name ?? 'error'})`,
      );
      return false;
    }
  }

  /**
   * Ends the Keycloak session of a refresh token, trying the client that issued it first.
   * 'ended': Keycloak accepted the token (so its claims are genuine); 'refused': Keycloak answered
   * 4xx (expired, already ended, not ours); 'unavailable': no answer, timeout or 5xx.
   */
  private async endKeycloakSessionByRefreshToken(refreshToken: string): Promise<'ended' | 'refused' | 'unavailable'> {
    const keycloakUrl = this.config.get<string>('keycloak.url');
    const logoutEndpoint = `${keycloakUrl}/realms/master/protocol/openid-connect/logout`;
    const browserClientId = this.keycloak.getPlatformOAuthClientId();
    const adminClientId = this.config.get<string>('keycloak.adminClientId') || 'admin-cli';
    const clients =
      AuthService.refreshTokenClient(refreshToken) === adminClientId
        ? [adminClientId, browserClientId]
        : [browserClientId, adminClientId];
    for (const clientId of [...new Set(clients)]) {
      try {
        await firstValueFrom(
          this.http.post(
            logoutEndpoint,
            new URLSearchParams({ client_id: clientId, refresh_token: refreshToken }).toString(),
            { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
          ),
        );
        return 'ended';
      } catch (err: any) {
        const status = err?.response?.status ?? err?.status;
        if (isKeycloakUnavailable(err) || typeof status !== 'number' || status >= 500) return 'unavailable';
        // 4xx: the token is not this client's, or no longer valid; the next client may take it.
      }
    }
    return 'refused';
  }

  /**
   * Dashboard sign-out (POST /auth/logout). Takes the access token (Authorization header), the
   * refresh token, or both; either alone is enough, and a repeat or an expired token is a no-op.
   *
   * 1. The access token's session, when its signature verifies (expiry not required), is recorded
   *    as ended BEFORE Keycloak is asked, so a Keycloak failure still leaves that session's access
   *    tokens refused by JwtStrategy.
   * 2. The refresh token ends its Keycloak session; once Keycloak accepted it, its session is
   *    recorded too (an unverified session id is never recorded).
   *
   * 503 only when nothing could be signed out: no session recorded and Keycloak did not answer.
   * Nothing here touches any other session, and a Redis failure only skips the record.
   */
  async logout(
    refreshToken?: string,
    postLogoutRedirectUri?: string,
    idToken?: string,
    accessToken?: string,
  ) {
    const recorded = new Set<string>();
    const bearerClaims = accessToken ? await verifiedSignOutClaims(accessToken, this.platformSigningKeys()) : null;
    const bearerSid = bearerClaims ? sessionIdOf(bearerClaims) : null;
    if (bearerSid && (await this.recordSignedOutSessions([bearerSid]))) recorded.add(bearerSid);

    let keycloakUnavailable = false;
    if (refreshToken) {
      const outcome = await this.endKeycloakSessionByRefreshToken(refreshToken);
      if (outcome === 'ended') {
        const sid = sessionIdOf((this.decodeJwtPayload(refreshToken) ?? {}) as Record<string, unknown>);
        if (sid && !recorded.has(sid) && (await this.recordSignedOutSessions([sid]))) recorded.add(sid);
      } else if (outcome === 'unavailable') {
        keycloakUnavailable = true;
        this.logger.warn('Sign-out: Keycloak did not answer while ending a dashboard session');
      }
    }
    if (keycloakUnavailable && !recorded.size) {
      throw new ServiceUnavailableException(coded('SIGN_OUT_FAILED', 'We could not sign you out right now. Please try again.'));
    }

    return { message: 'Logged out', logoutUrl: this.browserLogoutUrl(postLogoutRedirectUri, idToken) };
  }

  private decodeJwtPayload(token: string): Record<string, unknown> | null {
    try {
      const v = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
      return v && typeof v === 'object' ? v : null;
    } catch {
      return null;
    }
  }

  private browserLogoutUrl(postLogoutRedirectUri?: string, idToken?: string): string {
    const keycloakUrl = this.config.get<string>('keycloak.url');
    const keycloakPublicUrl = this.config.get<string>('keycloak.publicUrl') || keycloakUrl;
    const browserClientId = this.keycloak.getPlatformOAuthClientId();
    const appUrl = this.config.get<string>('appUrl') || 'http://localhost:3000';
    const normalizePostLogoutRedirect = (raw: string): string => {
      try {
        const u = new URL(raw);
        u.hash = '';
        u.pathname = u.pathname.replace(/\/+$/, '') || '/';
        return u.toString();
      } catch {
        return raw;
      }
    };
    const safeRedirect = (() => {
      const fallback = normalizePostLogoutRedirect(`${appUrl.replace(/\/+$/, '')}/login`);
      const allowedOrigins = new Set<string>();
      try {
        allowedOrigins.add(new URL(appUrl).origin);
      } catch {
        allowedOrigins.add('http://localhost:3000');
      }
      allowedOrigins.add('http://localhost:3000');
      allowedOrigins.add('http://127.0.0.1:3000');
      if (!postLogoutRedirectUri) return fallback;
      try {
        const requested = new URL(postLogoutRedirectUri);
        if (!['http:', 'https:'].includes(requested.protocol)) return fallback;
        if (!allowedOrigins.has(requested.origin)) return fallback;
        return normalizePostLogoutRedirect(requested.toString());
      } catch {
        return fallback;
      }
    })();

    const browserLogoutParams = new URLSearchParams({
      client_id: browserClientId,
      post_logout_redirect_uri: safeRedirect,
    });
    if (idToken) {
      browserLogoutParams.set('id_token_hint', idToken);
    }
    return `${keycloakPublicUrl}/realms/master/protocol/openid-connect/logout?` + browserLogoutParams.toString();
  }

  async forgotPassword(email: string) {
    const emailNorm = this.normalizeEmail(email);
    let kcUser = await this.keycloak.findPlatformUserByEmail(emailNorm);

    if (!kcUser) {
      // The KC account's email may be empty/drifted from the real address (the
      // DB is the source of truth). Resolve by DB id, then heal the KC email so
      // the reset can be sent and future email-based lookups work.
      const dbUserById = await this.prisma.user.findFirst({
        where: { email: { equals: emailNorm, mode: 'insensitive' } },
        select: { id: true },
      });
      if (dbUserById) {
        kcUser = await this.keycloak.getPlatformUserById(dbUserById.id);
        if (kcUser?.id && (kcUser.email || '').toLowerCase() !== emailNorm) {
          await this.keycloak.updatePlatformUserEmail(kcUser.id, emailNorm).catch(() => {});
        }
      }
    }

    if (!kcUser) {
      return { message: 'If that email exists, a reset link has been sent.' };
    }
    try {
      const methods = await this.keycloak.getPlatformUserSignInMethodsById(
        kcUser.id!,
        emailNorm,
      );
      if (methods.signOnMethod !== 'local') {
        // No password to reset. The answer stays generic (no account enumeration), but the
        // person gets a mail saying how they sign in instead of waiting for one that never
        // comes (#311).
        const dbUser = await this.prisma.user.findUnique({
          where: { email: emailNorm },
          select: { firstName: true, lastName: true, email: true, locale: true },
        });
        const displayName = dbUser ? getDisplayName(dbUser) : emailNorm.split('@')[0];
        const sent = await this.email
          .sendSocialAccountResetNotice(emailNorm, displayName, methods.signOnMethod, { userLocale: dbUser?.locale ?? null })
          .catch(() => null);
        if (sent) {
          this.logger.log(`[FORGOT_PASSWORD] ${emailNorm} signs in with ${methods.signOnMethod}: sign-in notice sent`);
        } else {
          this.logger.error(`[FORGOT_PASSWORD] ${emailNorm} signs in with ${methods.signOnMethod}: the notice could not be sent`);
        }
        return { message: 'If that email exists, a reset link has been sent.' };
      }
    } catch {
      // If provider check fails, continue with generic flow.
    }

    // Invalidate any previous unused tokens for this email
    await this.prisma.passwordResetToken.updateMany({
      where: { email: emailNorm, usedAt: null },
      data: { usedAt: new Date() },
    });

    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + AuthService.PASSWORD_RESET_TTL_MS);

    await this.prisma.passwordResetToken.create({
      // The digest only: whoever reads the table cannot use the link.
      data: { email: emailNorm, token: resetTokenDigest(token), expiresAt },
    });

    const expiresInMinutes = Math.round(AuthService.PASSWORD_RESET_TTL_MS / 60_000);

    // Use the user's display name for the password reset email
    const dbUser = await this.prisma.user.findUnique({
      where: { email: emailNorm },
      select: { firstName: true, lastName: true, email: true, locale: true },
    });
    const displayName = dbUser ? getDisplayName(dbUser) : emailNorm.split('@')[0];

    try {
      const emailResult = await this.email.sendPasswordResetLink(
        emailNorm,
        displayName,
        token,
        expiresInMinutes,
        { userLocale: dbUser?.locale ?? null },
      );
      
      if (!emailResult) {
        this.logger.error(`[FORGOT_PASSWORD] Email sending failed for ${emailNorm} - Resend returned null`);
      } else {
        this.logger.log(`[FORGOT_PASSWORD] Password reset link sent successfully to ${emailNorm}`);
      }
    } catch (err) {
      this.logger.error(`[FORGOT_PASSWORD] Exception while sending email to ${emailNorm}: ${err.message}`, err.stack);
    }

    // Always return generic success message to prevent email enumeration
    return { message: 'If that email exists, a reset link has been sent.' };
  }

  /**
   * A reset link's row, stored as its digest (`sha256:<hex>`), or as the token itself when an older
   * version wrote it. The stored digest itself is never accepted as a token.
   */
  private async findResetToken(token: string) {
    if (!token || token.startsWith(RESET_DIGEST_PREFIX)) return null;
    return (
      (await this.prisma.passwordResetToken.findUnique({ where: { token: resetTokenDigest(token) } })) ??
      (await this.prisma.passwordResetToken.findUnique({ where: { token } }))
    );
  }

  /**
   * Public check so the reset-password page can hide the form for dead links
   * without revealing whether the token was invalid, used, or expired.
   */
  async verifyResetToken(token: string): Promise<{ valid: boolean }> {
    const trimmed = (token || '').trim();
    if (!trimmed || trimmed.length > 200) {
      return { valid: false };
    }
    const row = await this.findResetToken(trimmed);
    const valid = !!(
      row &&
      !row.usedAt &&
      row.expiresAt.getTime() >= Date.now()
    );
    return { valid };
  }

  async resetPassword(token: string, newPassword: string) {
    const trimmed = (token || '').trim();
    const resetToken = await this.findResetToken(trimmed);

    const usable =
      !!resetToken &&
      !resetToken.usedAt &&
      resetToken.expiresAt.getTime() >= Date.now();

    if (!usable || !resetToken) {
      throw new BadRequestException(authError.resetLinkInvalid());
    }

    this.ensureStrongPassword(newPassword);

    let kcUser: any;
    // Platform accounts only; project realms keep their own flow.
    let sessionsRevoked: boolean | undefined;

    if (resetToken.realm) {
      kcUser = await this.keycloak.findUserByEmailInRealm(resetToken.realm, resetToken.email);
      if (!kcUser || !kcUser.id) {
        throw new BadRequestException(authError.userAccountNotFound());
      }
      try {
        const methods = await this.keycloak.getPlatformUserSignInMethodsById(
          kcUser.id,
          resetToken.email,
        );
        if (methods.signOnMethod !== 'local') {
          throw new BadRequestException(authError.socialPasswordDisabled(methods.signOnMethod));
        }
      } catch (err) {
        if (err instanceof BadRequestException) {
          throw err;
        }
      }
      await this.keycloak.resetUserPasswordInRealm(resetToken.realm, kcUser.id, newPassword);
    } else {
      kcUser = await this.keycloak.findPlatformUserByEmail(resetToken.email);
      if (!kcUser || !kcUser.id) {
        throw new BadRequestException(authError.userAccountNotFound());
      }
      const methods = await this.keycloak.getPlatformUserSignInMethodsById(
        kcUser.id,
        resetToken.email,
      );
      if (methods.signOnMethod !== 'local') {
        throw new BadRequestException(authError.socialPasswordDisabled(methods.signOnMethod));
      }
      await this.keycloak.resetPlatformUserPassword(kcUser.id, newPassword);
      // Before the sign-in below, so the session it opens is not ended.
      sessionsRevoked = (await this.endSessionsAfterPasswordChange(kcUser.id, resetToken.email)).sessionsRevoked;
    }

    await this.prisma.passwordResetToken.update({
      where: { id: resetToken.id },
      data: { usedAt: new Date() },
    });

    this.logger.log(`Password successfully reset for ${resetToken.email}`);
    await this.prisma.loginSecurityState.upsert({
      where: { email: this.normalizeEmail(resetToken.email) },
      create: {
        email: this.normalizeEmail(resetToken.email),
        failedAttempts: 0,
        consecutiveFailed: 0,
        lockedUntil: null,
        captchaAnswer: null,
        captchaQuestion: null,
        captchaExpiresAt: null,
      },
      update: {
        failedAttempts: 0,
        consecutiveFailed: 0,
        lockedUntil: null,
        captchaAnswer: null,
        captchaQuestion: null,
        captchaExpiresAt: null,
      },
    });
    // Auto sign-in after a platform password reset so the user lands straight in
    // the dashboard instead of a "now go sign in" screen. (Realm/project resets
    // keep the message-only flow — they don't log into the admin dashboard.)
    if (!resetToken.realm) {
      try {
        const tokens = await this.login(resetToken.email, newPassword);
        return { message: 'Your password has been reset.', autoSignedIn: true, sessionsRevoked, ...tokens };
      } catch (err) {
        this.logger.warn(`Auto sign-in after reset failed for ${resetToken.email}: ${err}`);
      }
    }

    return {
      message: 'Your password has been reset. You can now sign in.',
      ...(sessionsRevoked === undefined ? {} : { sessionsRevoked }),
    };
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new BadRequestException(coded('USER_NOT_FOUND', 'User not found'));
    if (user.avatarUrl?.startsWith('data:')) user.avatarUrl = await this.moveInlineAvatar(userId, user.avatarUrl);
    let authProvider: 'local' | 'google' | 'github' = 'local';
    let signOnMethod: 'local' | 'google' | 'github' = 'local';
    let forcePasswordChange = false;
    let hasPassword = true;
    try {
      // Both lookups run side by side and are bounded: a slow identity server held this
      // request ~20 s while every dashboard page waited on the profile (#338). Past the
      // bound the profile answers with the defaults below, like a failed lookup.
      const [methods, force] = await withDeadline(
        Promise.all([
          this.keycloak.getPlatformUserSignInMethodsById(userId, user.email),
          this.keycloak.getPlatformUserForcePasswordChangeById(userId, user.email),
        ]),
        PROFILE_IDENTITY_DEADLINE_MS,
      );
      authProvider = methods.authProvider;
      signOnMethod = methods.signOnMethod;
      forcePasswordChange = force;
      hasPassword = methods.hasPasswordAuth !== false;
    } catch (err: any) {
      this.logger.warn(`Profile of ${userId}: sign-in methods unavailable (${err?.message ?? err}); using defaults`);
      authProvider = 'local';
      signOnMethod = 'local';
      forcePasswordChange = false;
    }

    return {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      avatarUrl: user.avatarUrl,
      githubUsername: user.githubUsername,
      notifySignIn: user.notifySignIn,
      notifySignInNewDevice: user.notifySignInNewDevice,
      notifyTeamInvite: user.notifyTeamInvite,
      notifyBrowserPush: user.notifyBrowserPush,
      locale: user.locale,
      tours: toTourPreferences(user),
      role: user.role,
      createdAt: user.createdAt,
      authProvider,
      signOnMethod,
      canEditIdentityFields: authProvider === 'local',
      canChangePassword: signOnMethod === 'local',
      forcePasswordChange,
      // The password form asks for the current password (and the authenticator code) only when needed.
      hasPassword,
      mfaEnrolled: !!user.mfaEnrolledAt,
    };
  }

  async updateProfile(
    userId: string,
    data: {
      firstName?: string;
      lastName?: string;
      email?: string;
      githubUsername?: string;
      avatarUrl?: string;
      notifySignIn?: boolean;
      notifySignInNewDevice?: boolean;
      notifyTeamInvite?: boolean;
      notifyBrowserPush?: boolean;
      allowIdentityEdit?: boolean;
      locale?: string | null;
    },
  ) {
    const updateData: Record<string, any> = {};
    let authProvider: 'local' | 'google' | 'github' = 'local';
    let signOnMethod: 'local' | 'google' | 'github' = 'local';
    let forcePasswordChange = false;
    let hasPassword = true;
    try {
      const methods = await this.keycloak.getPlatformUserSignInMethodsById(userId);
      authProvider = methods.authProvider;
      signOnMethod = methods.signOnMethod;
      hasPassword = methods.hasPasswordAuth !== false;
      forcePasswordChange = await this.keycloak.getPlatformUserForcePasswordChangeById(userId);
    } catch {
      authProvider = 'local';
      signOnMethod = 'local';
      forcePasswordChange = false;
    }

    // The sign-in email is not changed here: an unverified address could claim another person's
    // invites (they bind to User.email) or a later Google/GitHub sign-in of that address, and
    // Keycloak would no longer match the database. The unchanged address, sent back with other
    // edits, is accepted and ignored.
    if (data.email !== undefined) {
      const current = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
      if (this.normalizeEmail(data.email) !== this.normalizeEmail(current?.email ?? '')) {
        throw new BadRequestException({
          code: 'EMAIL_CHANGE_NOT_AVAILABLE',
          message: 'Your sign-in email address cannot be changed here.',
        });
      }
    }

    if (data.firstName !== undefined) {
      updateData.firstName = data.firstName || null;
    }

    if (data.lastName !== undefined) {
      updateData.lastName = data.lastName || null;
    }

    if (data.githubUsername !== undefined) {
      if (data.githubUsername) {
        const existing = await this.prisma.user.findFirst({
          where: { githubUsername: data.githubUsername, NOT: { id: userId } },
        });
        if (existing) {
          throw new ConflictException(
            coded('GITHUB_ACCOUNT_LINKED_ELSEWHERE', `GitHub account "${data.githubUsername}" is already linked to another user`, { username: data.githubUsername }),
          );
        }
      }
      updateData.githubUsername = data.githubUsername || null;
    }

    if (data.avatarUrl !== undefined) {
      updateData.avatarUrl = await this.normaliseAvatarInput(userId, data.avatarUrl);
    }

    if (data.notifySignIn !== undefined) {
      updateData.notifySignIn = data.notifySignIn;
    }

    if (data.notifySignInNewDevice !== undefined) {
      updateData.notifySignInNewDevice = data.notifySignInNewDevice;
    }

    if (data.notifyTeamInvite !== undefined) {
      updateData.notifyTeamInvite = data.notifyTeamInvite;
    }

    if (data.notifyBrowserPush !== undefined) {
      updateData.notifyBrowserPush = data.notifyBrowserPush;
    }

    if (data.locale !== undefined) {
      updateData.locale = data.locale;
    }

    const user = await this.prisma.user.update({
      where: { id: userId },
      data: updateData,
    });

    return {
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      avatarUrl: user.avatarUrl,
      githubUsername: user.githubUsername,
      notifySignIn: user.notifySignIn,
      notifySignInNewDevice: user.notifySignInNewDevice,
      notifyTeamInvite: user.notifyTeamInvite,
      notifyBrowserPush: user.notifyBrowserPush,
      locale: user.locale,
      tours: toTourPreferences(user),
      role: user.role,
      createdAt: user.createdAt,
      authProvider,
      signOnMethod,
      canEditIdentityFields: authProvider === 'local',
      canChangePassword: signOnMethod === 'local',
      forcePasswordChange,
      hasPassword,
      mfaEnrolled: !!user.mfaEnrolledAt,
    };
  }

  async uploadAvatar(userId: string, file: Express.Multer.File): Promise<{ avatarUrl: string }> {
    if (!file?.buffer) throw new BadRequestException('Attach the image as the "file" field');
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif'];
    if (!allowedTypes.includes(file.mimetype)) {
      throw new BadRequestException(coded('AVATAR_TYPE_NOT_ALLOWED', 'Only JPEG, PNG, WebP, or GIF images are allowed'));
    }

    const maxSize = 5 * 1024 * 1024; // 5 MB
    if (file.size > maxSize) {
      throw new BadRequestException(coded('AVATAR_TOO_LARGE', 'Image must be smaller than 5 MB'));
    }

    const ext = file.originalname.split('.').pop()?.toLowerCase() || 'jpg';
    const avatarUrl = await this.storeAvatar(userId, file.buffer, file.mimetype, ext);
    await this.prisma.user.update({ where: { id: userId }, data: { avatarUrl } });
    return { avatarUrl };
  }

  /** Puts an avatar image in the public avatar bucket and returns its URL. */
  private async storeAvatar(userId: string, buffer: Buffer, mimetype: string, ext: string): Promise<string> {
    await this.ensureAvatarBucket();
    const safeExt = /^[a-z0-9]{1,5}$/.test(ext) ? ext : 'jpg';
    const objectName = `${userId}/avatar-${Date.now()}.${safeExt}`;
    const readable = new PassThrough();
    readable.end(buffer);
    await this.minioClient.putObject(AuthService.AVATAR_BUCKET, objectName, readable, buffer.length, {
      'Content-Type': mimetype,
    });
    const protocol = this.minioPublicSsl ? 'https' : 'http';
    const port = this.minioPublicPort !== 80 && this.minioPublicPort !== 443
      ? `:${this.minioPublicPort}`
      : '';
    this.logger.log(`Avatar stored for user ${userId}: ${objectName}`);
    return `${protocol}://${this.minioPublicEndpoint}${port}/${AuthService.AVATAR_BUCKET}/${objectName}`;
  }

  /**
   * The profile used to keep the picture inline as a data: URL, ~90 KB on
   * every profile and member response (#150). An inline image sent by an
   * older dashboard is stored in the bucket instead; any other value must be
   * an http(s) URL or empty.
   */
  private async normaliseAvatarInput(userId: string, value: string): Promise<string | null> {
    const v = (value ?? '').trim();
    if (!v) return null;
    if (v.startsWith('data:')) {
      const img = parseInlineImage(v);
      if (!img) throw new BadRequestException(coded('AVATAR_TYPE_NOT_ALLOWED', 'Only JPEG, PNG, WebP, or GIF images are allowed'));
      if (img.buffer.length > 5 * 1024 * 1024) throw new BadRequestException(coded('AVATAR_TOO_LARGE', 'Image must be smaller than 5 MB'));
      return this.storeAvatar(userId, img.buffer, img.mimetype, img.ext);
    }
    if (!/^https?:\/\//i.test(v) || v.length > 2048) {
      throw new BadRequestException(coded('AVATAR_URL_INVALID', 'avatarUrl must be an http(s) URL'));
    }
    return v;
  }

  /** A stored inline avatar moves to the bucket on first read; on failure the profile shows none rather than 90 KB. */
  private async moveInlineAvatar(userId: string, dataUrl: string): Promise<string | null> {
    const img = parseInlineImage(dataUrl);
    if (!img) return null;
    try {
      const url = await this.storeAvatar(userId, img.buffer, img.mimetype, img.ext);
      // Only replace the value that was read, so a concurrent new upload is never overwritten.
      await this.prisma.user.updateMany({ where: { id: userId, avatarUrl: dataUrl }, data: { avatarUrl: url } });
      return url;
    } catch (err: any) {
      this.logger.warn(`Moving the inline avatar of ${userId} to storage failed: ${err?.message ?? err}`);
      return null;
    }
  }

  async listManagementUsersPage(opts: { page: number; pageSize: number; q?: string }) {
    const page = Math.max(1, Math.floor(opts.page));
    const pageSize = Math.min(100, Math.max(1, Math.floor(opts.pageSize)));
    const skip = (page - 1) * pageSize;
    const rawQ = opts.q?.trim() ? escapeLike(opts.q.trim()) : undefined;
    const where =
      rawQ && rawQ.length > 0
        ? {
            OR: [
              { email: { contains: rawQ, mode: 'insensitive' as const } },
              { firstName: { contains: rawQ, mode: 'insensitive' as const } },
              { lastName: { contains: rawQ, mode: 'insensitive' as const } },
            ],
          }
        : {};

    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: pageSize,
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
          createdAt: true,
          _count: {
            select: { teamMembers: true },
          },
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    // Lock state lives in loginSecurityState (keyed by email), separate from the
    // user row — fetch it for this page so ROOT can see/clear locked accounts.
    const emails = users.map((u) => u.email);
    const securityStates = emails.length
      ? await this.prisma.loginSecurityState.findMany({
          where: { email: { in: emails } },
          select: { email: true, lockedUntil: true },
        })
      : [];
    const lockUntilByEmail = new Map(
      securityStates.map((s) => [s.email, s.lockedUntil]),
    );

    // A slow or failing Keycloak must not empty the list (#383): rows it gave no answer for keep
    // the defaults, are marked, and the answer says how many there are so the page can say so.
    const { snapshots } = await this.keycloak
      .getPlatformUserManagementSnapshots(users)
      .catch((err: any) => {
        this.logger.warn(`User list without sign-in state: ${err?.message ?? err}`);
        return { snapshots: [] as Array<null>, unavailable: users.length };
      });
    const enriched = users.map((u, i) => {
      const snap = snapshots[i] ?? null;
      return {
        ...u,
        lockedUntil: lockUntilByEmail.get(u.email) ?? null,
        ...(snap ?? {
          isActive: true,
          authProvider: 'local' as const,
          signOnMethod: 'local' as const,
          linkedProviders: [] as Array<'google' | 'github'>,
        }),
        signInStateUnavailable: snap === null,
      };
    });

    return {
      users: enriched,
      total,
      signInStateUnavailable: enriched.filter((u) => u.signInStateUnavailable).length,
    };
  }

  /**
   * Clear a failed-login lockout so the user can sign in immediately, instead
   * of waiting out the 30-minute window. ROOT/management action.
   */
  async unlockManagementUserAccount(targetUserId: string, currentUserId: string) {
    await this.assertManagementRank(currentUserId, targetUserId);
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { email: true },
    });
    if (!target) throw new NotFoundException(coded('USER_NOT_FOUND', 'User not found'));

    // updateMany is a no-op (not an error) when the user never had a security
    // row, so this is safe whether or not they were actually locked.
    await this.prisma.loginSecurityState.updateMany({
      where: { email: target.email },
      data: { failedAttempts: 0, consecutiveFailed: 0, lockedUntil: null },
    });

    // Also clear Keycloak's own brute-force lock — otherwise the account stays
    // locked at the auth layer and logins fail with "incorrect" credentials.
    await this.keycloak.clearBruteForceLock(targetUserId);

    this.logger.log(`Login lock cleared for ${target.email} (${targetUserId})`);
    return { unlocked: true };
  }

  /**
   * Rank rule for the management user actions. The routes are gated by the single
   * canManageUsers flag, which ROOT may delegate; the flag alone must not let a delegated
   * manager reach ROOT. Only ROOT may grant ROOT or act on a ROOT account, a non-ROOT manager
   * may not act on anyone who outranks it, and nobody below ROOT changes their own role.
   * A missing target is left to the caller's own not-found answer.
   */
  private async assertManagementRank(
    currentUserId: string,
    targetUserId: string,
    requestedRole?: 'USER' | 'ADMIN' | 'ROOT',
  ): Promise<void> {
    const rank = { USER: 0, ADMIN: 1, ROOT: 2 } as const;
    const [actor, target] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: currentUserId }, select: { id: true, role: true } }),
      this.prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true, role: true } }),
    ]);
    if (!actor) throw new ForbiddenException(coded('ACTION_NOT_ALLOWED', 'Not allowed'));
    if (actor.role === 'ROOT') return;
    if (requestedRole === 'ROOT') {
      throw new ForbiddenException('Only a ROOT user can grant the ROOT role');
    }
    if (requestedRole !== undefined && currentUserId === targetUserId) {
      throw new ForbiddenException('You cannot change your own role');
    }
    if (!target) return;
    const actorRank = rank[actor.role as keyof typeof rank] ?? 0;
    const targetRank = rank[target.role as keyof typeof rank] ?? 0;
    if (target.role === 'ROOT' || targetRank > actorRank) {
      throw new ForbiddenException('Only a ROOT user can manage this account');
    }
  }

  async updateUserRoleByRoot(currentUserId: string, targetUserId: string, role: string) {
    const allowedRoles = new Set(['USER', 'ADMIN', 'ROOT']);
    if (!allowedRoles.has(role)) {
      throw new BadRequestException('Invalid role');
    }
    await this.assertManagementRank(currentUserId, targetUserId, role as 'USER' | 'ADMIN' | 'ROOT');
    if (currentUserId === targetUserId && role !== 'ROOT') {
      throw new BadRequestException('Root user cannot remove own ROOT role');
    }
    return this.prisma.user.update({
      where: { id: targetUserId },
      data: { role: role as 'USER' | 'ADMIN' | 'ROOT' },
      select: {
        id: true,
        email: true,
        role: true,
      },
    });
  }

  async setManagementUserSignInMethodByRoot(
    targetUserId: string,
    method: 'local' | 'google' | 'github',
    currentUserId: string,
  ) {
    await this.assertManagementRank(currentUserId, targetUserId);
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, email: true },
    });
    if (!target) {
      throw new BadRequestException(coded('USER_NOT_FOUND', 'User not found'));
    }
    await this.keycloak.setPlatformUserAuthProviderOverrideById(
      targetUserId,
      target.email,
      method,
    );
    return {
      id: target.id,
      email: target.email,
      authProvider: method,
    };
  }

  async resetManagementUserPasswordByRoot(
    currentUserId: string,
    targetUserId: string,
    newPassword: string,
    forceChangeOnFirstLogin: boolean,
  ) {
    if (!newPassword || newPassword.trim().length === 0) {
      throw new BadRequestException(coded('PASSWORD_REQUIRED', 'Password is required'));
    }
    this.ensureStrongPassword(newPassword);
    await this.assertManagementRank(currentUserId, targetUserId);
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, email: true },
    });
    if (!target) {
      throw new BadRequestException(coded('USER_NOT_FOUND', 'User not found'));
    }
    const methods = await this.keycloak.getPlatformUserSignInMethodsById(targetUserId);
    if (methods.signOnMethod !== 'local') {
      throw new BadRequestException(
        coded('PASSWORD_RESET_NOT_AVAILABLE', `Password reset is disabled for ${methods.signOnMethod} sign-up users.`, { provider: methods.signOnMethod }),
      );
    }

    await this.keycloak.resetPlatformUserPasswordWithPolicy(
      targetUserId,
      newPassword,
      forceChangeOnFirstLogin,
    );

    // A password reset must fully restore the ability to log in: clear our own
    // failed-attempt counters (which also drive the login captcha) and any
    // lock window, so the user isn't blocked by a leftover captcha/lock right
    // after the reset. (Keycloak's brute-force lock is cleared inside
    // resetPlatformUserPasswordWithPolicy.)
    await this.prisma.loginSecurityState.updateMany({
      where: { email: target.email },
      data: { failedAttempts: 0, consecutiveFailed: 0, lockedUntil: null },
    });

    const { sessionsRevoked } = await this.endSessionsAfterPasswordChange(targetUserId, target.email);

    this.logger.log(
      `Root user ${currentUserId} reset password for ${targetUserId} (forceChangeOnFirstLogin=${forceChangeOnFirstLogin})`,
    );

    return {
      id: target.id,
      email: target.email,
      forceChangeOnFirstLogin,
      sessionsRevoked,
    };
  }

  async listManagementTeams() {
    const teams = await this.prisma.team.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        members: {
          where: { role: 'OWNER' },
          include: {
            user: {
              select: {
                id: true,
                email: true,
                firstName: true,
                lastName: true,
              },
            },
          },
          take: 1,
        },
        subscription: { select: { plan: { select: { name: true, displayName: true } } } },
        _count: {
          select: {
            members: true,
            projects: true,
          },
        },
      },
    });

    // Awake and deactivated counts per team in one grouped query.
    const grouped = await this.prisma.project.groupBy({
      by: ['teamId', 'status'],
      where: { status: { not: 'DELETED' } },
      _count: { _all: true },
    });
    const counts = new Map<string, { awake: number; deactivated: number }>();
    for (const g of grouped) {
      const c = counts.get(g.teamId) ?? { awake: 0, deactivated: 0 };
      // A project being set up counts as awake; a failed setup counts as neither (#331).
      if (g.status === 'ACTIVE' || g.status === 'PROVISIONING') c.awake += g._count._all;
      else if (g.status !== 'FAILED') c.deactivated += g._count._all;
      counts.set(g.teamId, c);
    }

    return teams.map((team) => ({
      id: team.id,
      name: team.name,
      slug: team.slug,
      createdAt: team.createdAt,
      memberCount: team._count.members,
      projectCount: team._count.projects,
      owner: team.members[0]?.user ?? null,
      publicId: team.publicId,
      kind: team.kind,
      isPersonal: !!team.personalForUserId,
      plan: team.subscription?.plan
        ? { name: team.subscription.plan.name, displayName: team.subscription.plan.displayName }
        : null,
      organizationMigratedAt: team.organizationMigratedAt,
      isInternal: team.isInternal,
      projectsAwake: counts.get(team.id)?.awake ?? 0,
      projectsDeactivated: counts.get(team.id)?.deactivated ?? 0,
    }));
  }

  async deleteManagementTeamByRoot(teamId: string) {
    const team = await this.prisma.team.findUnique({
      where: { id: teamId },
      select: {
        id: true,
        name: true,
        personalForUserId: true,
        _count: {
          select: {
            projects: true,
          },
        },
      },
    });
    if (!team) {
      throw new BadRequestException(coded('TEAM_NOT_FOUND', 'Team not found'));
    }
    if (team.personalForUserId) {
      throw new BadRequestException(coded('PERSONAL_TEAM_NOT_DELETABLE', 'Personal teams cannot be deleted'));
    }
    if (team._count.projects > 0) {
      throw new BadRequestException(
        coded('TEAM_HAS_PROJECTS', 'Team cannot be deleted while it still has projects'),
      );
    }

    // The payment processor before the rows: they hold the only record of what to cancel.
    await this.billing.endProcessorSubscription(teamId);

    await this.prisma.$transaction([
      this.prisma.user.updateMany({
        where: { activeTeamId: teamId },
        data: { activeTeamId: null },
      }),
      this.prisma.team.delete({
        where: { id: teamId },
      }),
    ]);

    return { id: team.id, name: team.name, deleted: true as const };
  }

  async setManagementUserActiveByRoot(currentUserId: string, targetUserId: string, isActive: boolean) {
    if (currentUserId === targetUserId && !isActive) {
      throw new BadRequestException('Root user cannot deactivate own account');
    }
    await this.assertManagementRank(currentUserId, targetUserId);
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, email: true },
    });
    if (!target) {
      throw new BadRequestException(coded('USER_NOT_FOUND', 'User not found'));
    }
    // The platform row first when deactivating, so the user's API tokens stop at once even if
    // the Keycloak call fails; when activating, Keycloak first, so a failure leaves them refused.
    if (!isActive) await this.prisma.user.update({ where: { id: targetUserId }, data: { disabledAt: new Date() } });
    await this.keycloak.setPlatformUserEnabledById(targetUserId, isActive);
    if (isActive) await this.prisma.user.update({ where: { id: targetUserId }, data: { disabledAt: null } });
    if (!isActive) {
      // Access tokens already issued stay valid until they expire unless their sessions are ended
      // and recorded (SEC-61). Best effort: the account is disabled either way.
      const devices = await this.signedInDevices(targetUserId);
      let ended: string[] = [];
      try {
        ({ ended } = await this.keycloak.endPlatformUserSessions(targetUserId, { email: target.email }));
      } catch (err: any) {
        this.logger.warn(`Could not end the sessions of deactivated user ${targetUserId}: ${err?.message ?? err}`);
      }
      await this.retireMobileDevices(targetUserId, devices, ended);
    }
    return { id: target.id, email: target.email, isActive };
  }

  async getRolePermissionsByRoot() {
    const existing = await this.prisma.rolePermission.findMany();
    const existingByRole = new Map(existing.map((row) => [row.role, row]));

    for (const role of ['USER', 'ADMIN', 'ROOT'] as const) {
      if (!existingByRole.has(role)) {
        const created = await this.prisma.rolePermission.create({
          data: {
            role,
            ...AuthService.DEFAULT_ROLE_PERMISSIONS[role],
          },
        });
        existingByRole.set(role, created);
      }
    }

    return (['USER', 'ADMIN', 'ROOT'] as const).map((role) => {
      const row = existingByRole.get(role)!;
      return {
        role,
        canAccessManagement: row.canAccessManagement,
        canManageUsers: row.canManageUsers,
        canManageTeams: row.canManageTeams,
        canManagePlans: row.canManagePlans,
        canManageUserPackages: row.canManageUserPackages,
        canModerateFeedback: row.canModerateFeedback,
        canViewAuditLogs: row.canViewAuditLogs,
        canViewRootAlerts: row.canViewRootAlerts,
      };
    });
  }

  async updateRolePermissionsByRoot(role: 'USER' | 'ADMIN' | 'ROOT', patch: Partial<RolePermissionMatrix>) {
    if (role === 'ROOT') {
      throw new BadRequestException('ROOT permissions are fixed and cannot be edited');
    }

    const allowedKeys: RolePermissionKey[] = [
      'canAccessManagement',
      'canManageUsers',
      'canManageTeams',
      'canManagePlans',
      'canManageUserPackages',
      'canModerateFeedback',
      'canViewAuditLogs',
      'canViewRootAlerts',
    ];
    const data: Partial<RolePermissionMatrix> = {};
    for (const key of allowedKeys) {
      if (typeof patch[key] === 'boolean') {
        data[key] = patch[key];
      }
    }

    const updated = await this.prisma.rolePermission.upsert({
      where: { role },
      create: {
        role,
        ...AuthService.DEFAULT_ROLE_PERMISSIONS[role],
        ...data,
      },
      update: data,
    });

    return {
      role: updated.role,
      canAccessManagement: updated.canAccessManagement,
      canManageUsers: updated.canManageUsers,
      canManageTeams: updated.canManageTeams,
      canManagePlans: updated.canManagePlans,
      canManageUserPackages: updated.canManageUserPackages,
      canModerateFeedback: updated.canModerateFeedback,
      canViewAuditLogs: updated.canViewAuditLogs,
      canViewRootAlerts: updated.canViewRootAlerts,
    };
  }

  async getManagementPermissionsForUser(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    if (!user) {
      throw new BadRequestException(coded('USER_NOT_FOUND', 'User not found'));
    }

    if (user.role === 'ROOT') {
      return {
        role: 'ROOT' as const,
        canAccessManagement: true,
        canManageUsers: true,
        canManageTeams: true,
        canManagePlans: true,
        canManageUserPackages: true,
        canModerateFeedback: true,
        canViewAuditLogs: true,
        canViewRootAlerts: true,
      };
    }

    const fallback = AuthService.DEFAULT_ROLE_PERMISSIONS[user.role as 'USER' | 'ADMIN'];
    const row = await this.prisma.rolePermission.upsert({
      where: { role: user.role },
      create: { role: user.role, ...fallback },
      update: {},
    });

    return {
      role: row.role,
      canAccessManagement: row.canAccessManagement,
      canManageUsers: row.canManageUsers,
      canManageTeams: row.canManageTeams,
      canManagePlans: row.canManagePlans,
      canManageUserPackages: row.canManageUserPackages,
      canModerateFeedback: row.canModerateFeedback,
      canViewAuditLogs: row.canViewAuditLogs,
      canViewRootAlerts: row.canViewRootAlerts,
    };
  }

}

const INLINE_IMAGE_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/** `data:image/png;base64,...` → bytes, type and extension; null for anything else. */
export function parseInlineImage(value: string): { buffer: Buffer; mimetype: string; ext: string } | null {
  const m = /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(value);
  if (!m) return null;
  const mimetype = m[1].toLowerCase();
  const ext = INLINE_IMAGE_TYPES[mimetype];
  if (!ext) return null;
  const buffer = Buffer.from(m[2], 'base64');
  return buffer.length > 0 ? { buffer, mimetype, ext } : null;
}

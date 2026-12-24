import {
  BadRequestException,
  GoneException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { InjectQueue } from '@nestjs/bullmq';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Job, Queue } from 'bullmq';
import { firstValueFrom } from 'rxjs';
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'crypto';
import { rateLimited, windowLeft } from '../../common/errors/auth-errors';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { StorageService } from '../storage/storage.service';
import { EmailService } from '../email/email.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { ACCOUNT_EXPORT_QUEUE } from '../queue/queue.module';
import { COUNT_HIT } from '../../common/guards/rate-limit.guard';
import { rethrowIfKeycloakDown } from '../../common/auth/keycloak-resilience';
import { coded } from '../../common/errors/coded';
import { accountExportCode, codeBeside } from '../../common/text-codes/screen-text-codes';
import type { TextCode } from '../../common/text-codes/text-codes';

export const ACCOUNT_EXPORT_BUCKET = 'bf-platform-account-exports';
/** One export per user per 24 hours. */
export const ACCOUNT_EXPORT_WINDOW_S = 24 * 60 * 60;
/** The archive is downloadable for 7 days, then deleted. */
export const ACCOUNT_EXPORT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Re-authentication attempts per user (password or e-mail code) per window. */
export const REAUTH_MAX_ATTEMPTS = 10;
const REAUTH_WINDOW_S = 15 * 60;
const EMAIL_CODE_TTL_S = 10 * 60;
const EMAIL_CODE_MAX_SENDS = 3;

/** 32 hex characters from 16 random bytes, behind a fixed prefix: unguessable, never an integer for BullMQ. */
const EXPORT_ID = /^ax_[0-9a-f]{32}$/;

export interface AccountExportJobData {
  userId: string;
  requestedAt: string;
}

export interface AccountExportJobResult {
  bucket: string;
  objectKey: string;
  filename: string;
  size: number;
  readyAt: string;
  expiresAt: string;
}

export type AccountExportState = 'queued' | 'running' | 'ready' | 'failed' | 'expired';

export interface AccountExportStatus {
  id: string;
  state: AccountExportState;
  requestedAt: string;
  readyAt?: string;
  expiresAt?: string;
  size?: number;
  error?: string;
  errorCode?: TextCode;
}

export type ReauthMethod = 'password' | 'email_code';

export interface ExportRequestCredentials {
  password?: string;
  /** Authenticator code, when the account has two-factor authentication. */
  code?: string;
  /** One-time code mailed by {@link AccountExportService.sendEmailCode} (accounts without a password). */
  emailCode?: string;
}

const keys = {
  rateLimit: (userId: string) => `account-export:rl:${userId}`,
  latest: (userId: string) => `account-export:latest:${userId}`,
  reauthHits: (userId: string) => `account-export:reauth:${userId}`,
  emailCode: (userId: string) => `account-export:email-code:${userId}`,
  emailCodeSends: (userId: string) => `account-export:email-code-sends:${userId}`,
};

const sha256 = (s: string) => createHash('sha256').update(s).digest();

export function newAccountExportId(): string {
  return `ax_${randomBytes(16).toString('hex')}`;
}

/**
 * "Download my data" (GDPR Art. 15/20, KVKK m.11): a platform user asks for a ZIP of their own
 * account data. Re-authentication first, one export per 24 hours, an audit row for the request
 * and for each download, the archive kept 7 days. Job state lives in BullMQ and Redis, the file
 * in its own platform bucket; no table.
 */
@Injectable()
export class AccountExportService {
  private readonly logger = new Logger(AccountExportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly storage: StorageService,
    private readonly email: EmailService,
    private readonly keycloak: KeycloakAdminService,
    private readonly http: HttpService,
    private readonly config: ConfigService,
    @InjectQueue(ACCOUNT_EXPORT_QUEUE) private readonly queue: Queue,
  ) {}

  /** Durable Redis: a rate-limit or code key must not be evicted like a cache entry. */
  private kv() {
    return this.redis.getDurableClient();
  }

  // ── Overview, status, download ──

  async overview(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true, mfaEnrolledAt: true } });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND', 'User not found'));
    const [reauth, nextAllowedAt, latestId] = await Promise.all([
      this.reauthMethod(userId, user.email),
      this.nextAllowedAt(userId),
      this.kv().get(keys.latest(userId)),
    ]);
    const latest = latestId ? await this.status(userId, latestId).catch(() => null) : null;
    return { reauth, twoFactor: !!user.mfaEnrolledAt, nextAllowedAt, latest };
  }

  /** The job, only when it belongs to `userId`; anything else is the same 404. */
  private async ownedJob(userId: string, id: string): Promise<Job<AccountExportJobData, AccountExportJobResult>> {
    if (typeof id !== 'string' || !EXPORT_ID.test(id)) throw new NotFoundException(coded('ACCOUNT_EXPORT_NOT_FOUND', 'Export not found'));
    const job = (await this.queue.getJob(id)) as Job<AccountExportJobData, AccountExportJobResult> | undefined;
    if (!job || job.data?.userId !== userId) throw new NotFoundException(coded('ACCOUNT_EXPORT_NOT_FOUND', 'Export not found'));
    return job;
  }

  async status(userId: string, id: string, now = Date.now()): Promise<AccountExportStatus> {
    const job = await this.ownedJob(userId, id);
    const state = await job.getState();
    const base = { id, requestedAt: job.data.requestedAt };
    if (state === 'completed') {
      const r = job.returnvalue;
      if (!r || now >= Date.parse(r.expiresAt)) return { ...base, state: 'expired', expiresAt: r?.expiresAt };
      return { ...base, state: 'ready', readyAt: r.readyAt, expiresAt: r.expiresAt, size: r.size };
    }
    if (state === 'failed') {
      const error = 'The export could not be made. Please try again.';
      return { ...base, state: 'failed', error, ...codeBeside('errorCode', accountExportCode, error) };
    }
    if (state === 'active') return { ...base, state: 'running' };
    return { ...base, state: 'queued' };
  }

  async download(userId: string, id: string, traceId?: string, now = Date.now()) {
    const job = await this.ownedJob(userId, id);
    if ((await job.getState()) !== 'completed' || !job.returnvalue) {
      throw new BadRequestException({ code: 'EXPORT_NOT_READY', message: 'The export is not ready yet.' });
    }
    const r = job.returnvalue;
    if (now >= Date.parse(r.expiresAt)) {
      throw new GoneException(coded('ACCOUNT_EXPORT_EXPIRED', 'This export has expired. Exports are kept for 7 days; start a new one.'));
    }
    let file: Awaited<ReturnType<StorageService['getPlatformObject']>>;
    try {
      file = await this.storage.getPlatformObject(r.bucket, r.objectKey);
    } catch (err: any) {
      if (err?.code === 'NotFound' || err?.code === 'NoSuchKey' || err?.statusCode === 404) {
        throw new GoneException(coded('ACCOUNT_EXPORT_EXPIRED', 'This export has expired. Exports are kept for 7 days; start a new one.'));
      }
      this.logger.error(`Account export download failed for ${id}: ${err?.message ?? err}`);
      throw new ServiceUnavailableException(coded('ACCOUNT_EXPORT_UNREADABLE', 'The export file cannot be read right now. Please try again shortly.'));
    }
    await this.audit(userId, 'account.export.downloaded', id, traceId, { size: r.size });
    return { ...file, filename: r.filename };
  }

  // ── Request ──

  async request(userId: string, creds: ExportRequestCredentials, traceId?: string): Promise<AccountExportStatus> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, mfaEnrolledAt: true },
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND', 'User not found'));

    // Cheap check first, so a refused request costs no sign-in at the identity server.
    await this.assertNotLimited(userId);
    await this.reauthenticate(userId, user.email, !!user.mfaEnrolledAt, creds);

    const id = newAccountExportId();
    // The authoritative check: SET NX, so two requests at once start one export.
    const took = await this.kv().set(keys.rateLimit(userId), id, 'EX', ACCOUNT_EXPORT_WINDOW_S, 'NX');
    if (took !== 'OK') await this.assertNotLimited(userId, true);

    const requestedAt = new Date().toISOString();
    try {
      await this.queue.add('account-export', { userId, requestedAt } satisfies AccountExportJobData, {
        jobId: id,
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        // A day longer than the file, so a late status call says "expired" rather than "not found".
        removeOnComplete: { age: ACCOUNT_EXPORT_TTL_MS / 1000 + 24 * 60 * 60 },
        removeOnFail: { age: ACCOUNT_EXPORT_TTL_MS / 1000 },
      });
    } catch (err) {
      await this.kv().del(keys.rateLimit(userId));
      throw err;
    }
    await this.kv().set(keys.latest(userId), id, 'EX', Math.ceil(ACCOUNT_EXPORT_TTL_MS / 1000) + 24 * 60 * 60);
    await this.audit(userId, 'account.export.requested', id, traceId);
    return { id, state: 'queued', requestedAt };
  }

  /** Called by the processor when a job failed for good: the user may try again at once. */
  async releaseRateLimit(userId: string, id: string): Promise<void> {
    const kv = this.kv();
    if ((await kv.get(keys.rateLimit(userId))) === id) await kv.del(keys.rateLimit(userId));
  }

  private async nextAllowedAt(userId: string): Promise<string | null> {
    const ms = await this.kv().pttl(keys.rateLimit(userId));
    return ms > 0 ? new Date(Date.now() + ms).toISOString() : null;
  }

  private async assertNotLimited(userId: string, force = false): Promise<void> {
    const next = await this.nextAllowedAt(userId);
    if (!next && !force) return;
    const retryAfterSeconds = next ? Math.max(1, Math.ceil((Date.parse(next) - Date.now()) / 1000)) : ACCOUNT_EXPORT_WINDOW_S;
    throw new HttpException(
      {
        code: 'EXPORT_RATE_LIMITED',
        message: 'You can request one data export every 24 hours.',
        details: { nextAllowedAt: next, retryAfterSeconds },
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  // ── Re-authentication ──

  /** Accounts with a basefyio password confirm it; accounts that sign in with Google or GitHub get a mailed code. */
  async reauthMethod(userId: string, email: string): Promise<ReauthMethod> {
    const m = await this.keycloak.getPlatformUserSignInMethodsById(userId, email);
    return m.signOnMethod === 'local' && m.hasPasswordAuth ? 'password' : 'email_code';
  }

  private async countAttempt(userId: string): Promise<void> {
    const hits = Number(
      await this.redis.getClient().eval(COUNT_HIT, 1, keys.reauthHits(userId), String(REAUTH_WINDOW_S)),
    );
    if (hits > REAUTH_MAX_ATTEMPTS) {
      throw rateLimited('Too many attempts. Please try again later.', await windowLeft(this.redis.getClient(), keys.reauthHits(userId)));
    }
  }

  /**
   * 400 (never 401) on a wrong credential: the dashboard answers a 401 by refreshing its
   * session and sending the request again.
   */
  private reauthFailed(method: ReauthMethod): BadRequestException {
    const message = method === 'email_code' ? 'The code is wrong or has expired.' : 'Wrong password or authenticator code.';
    return new BadRequestException({ code: 'REAUTH_FAILED', message, details: { method } });
  }

  private async reauthenticate(userId: string, email: string, twoFactor: boolean, creds: ExportRequestCredentials) {
    const method = await this.reauthMethod(userId, email);
    await this.countAttempt(userId);

    if (method === 'email_code') {
      const given = String(creds.emailCode ?? '').trim();
      if (!given) {
        throw new BadRequestException({ code: 'REAUTH_EMAIL_CODE_REQUIRED', message: 'Enter the code we mailed to you.' });
      }
      const stored = await this.kv().get(keys.emailCode(userId));
      const a = sha256(given);
      const b = Buffer.from(stored ?? '', 'hex');
      const ok = b.length === a.length && timingSafeEqual(a, b);
      if (!ok) throw this.reauthFailed('email_code');
      await this.kv().del(keys.emailCode(userId)); // one use
      return;
    }

    if (!creds.password) {
      throw new BadRequestException({ code: 'REAUTH_PASSWORD_REQUIRED', message: 'Enter your password.' });
    }
    if (twoFactor && !creds.code) {
      throw new BadRequestException({ code: 'REAUTH_CODE_REQUIRED', message: 'Enter the code from your authenticator app.' });
    }
    if (!(await this.passwordGrant(email, creds.password, creds.code))) throw this.reauthFailed('password');
  }

  /**
   * A password grant on the dashboard sign-in's client, the check the other sensitive actions use.
   * The session the grant opens is ended at once. Never logs the password or a token.
   */
  private async passwordGrant(email: string, password: string, totp?: string): Promise<boolean> {
    const keycloakUrl = this.config.get<string>('keycloak.url');
    const clientId = this.config.get<string>('keycloak.adminClientId')!;
    const params = new URLSearchParams({ grant_type: 'password', client_id: clientId, username: email, password });
    if (totp) params.set('totp', totp);
    let refreshToken: string | undefined;
    try {
      const res = await firstValueFrom(
        this.http.post(`${keycloakUrl}/realms/master/protocol/openid-connect/token`, params.toString(), {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }),
      );
      refreshToken = res.data?.refresh_token;
    } catch (err) {
      rethrowIfKeycloakDown(err);
      return false;
    }
    if (refreshToken) {
      await firstValueFrom(
        this.http.post(
          `${keycloakUrl}/realms/master/protocol/openid-connect/logout`,
          new URLSearchParams({ client_id: clientId, refresh_token: refreshToken }).toString(),
          { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
        ),
      ).catch(() => undefined);
    }
    return true;
  }

  /** Mails a 6-digit code to an account that has no password. At most 3 per 10 minutes. */
  async sendEmailCode(userId: string): Promise<{ sent: true; expiresInSeconds: number }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, firstName: true, locale: true },
    });
    if (!user) throw new NotFoundException(coded('USER_NOT_FOUND', 'User not found'));
    if ((await this.reauthMethod(userId, user.email)) !== 'email_code') {
      throw new BadRequestException({ code: 'REAUTH_USE_PASSWORD', message: 'This account has a password: confirm with it, not with an e-mailed code.' });
    }
    await this.assertNotLimited(userId);
    const sends = Number(
      await this.redis.getClient().eval(COUNT_HIT, 1, keys.emailCodeSends(userId), String(EMAIL_CODE_TTL_S)),
    );
    if (sends > EMAIL_CODE_MAX_SENDS) {
      throw new HttpException(coded('REAUTH_TOO_MANY_CODES', 'Too many codes requested. Please wait a few minutes.'), HttpStatus.TOO_MANY_REQUESTS);
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.kv().set(keys.emailCode(userId), sha256(code).toString('hex'), 'EX', EMAIL_CODE_TTL_S);
    await this.email.sendAccountExportCode(user.email, user.firstName || user.email, code, { userLocale: user.locale });
    return { sent: true, expiresInSeconds: EMAIL_CODE_TTL_S };
  }

  // ── Audit, expiry ──

  async audit(
    userId: string,
    action: 'account.export.requested' | 'account.export.downloaded' | 'account.export.ready' | 'account.export.failed',
    exportId: string,
    traceId?: string,
    extra?: Record<string, unknown>,
  ): Promise<void> {
    try {
      const actor = await this.prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
      await this.prisma.auditLog.create({
        data: {
          traceId: traceId || randomUUID(),
          actorUserId: userId,
          actorRole: actor?.role ?? 'USER',
          action,
          resourceType: 'account_export',
          resourceId: exportId,
          severity: 'MEDIUM',
          success: action !== 'account.export.failed',
          afterJson: { audit: 'basefyio.account_export', exportId, ...(extra ?? {}) },
        },
      });
    } catch (err: any) {
      // The audit row never blocks the user's request.
      this.logger.warn(`account export audit not written (${action} ${exportId}): ${err?.message ?? err}`);
    }
  }

  /** Archives are deleted 7 days after they were made (hourly sweep). */
  @Cron(CronExpression.EVERY_HOUR)
  async cleanupExpired(now = Date.now()): Promise<number> {
    let removed = 0;
    try {
      await this.storage.ensurePlatformBucket(ACCOUNT_EXPORT_BUCKET);
      const objects = await this.storage.listPlatformObjects(ACCOUNT_EXPORT_BUCKET);
      for (const o of objects) {
        if (now - o.lastModified.getTime() >= ACCOUNT_EXPORT_TTL_MS) {
          await this.storage.removePlatformObject(ACCOUNT_EXPORT_BUCKET, o.name);
          removed++;
        }
      }
    } catch (err: any) {
      this.logger.warn(`Account export cleanup failed: ${err?.message ?? err}`);
    }
    return removed;
  }
}

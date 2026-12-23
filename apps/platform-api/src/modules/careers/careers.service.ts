import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JobApplication, JobPostingStatus, Prisma, UserRole } from '@prisma/client';
import { createHash, createHmac, randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { EmailService } from '../email/email.service';
import { RedisService } from '../redis/redis.service';
import { RealtimeEventsService } from '../../common/realtime/realtime-events.service';
import { COUNT_HIT } from '../../common/guards/rate-limit.guard';
import { FeatureFlagsService } from '../features/feature-flags.service';
import { TurnstileService } from '../auth/turnstile.service';
import {
  ADDRESS_LIMIT,
  CAREERS_BUCKET,
  CAREERS_NOTICE_VERSION,
  DUPLICATE_WINDOW_DAYS,
  IP_LIMIT,
  OPEN_APPLICATION_SLUG,
  OPEN_APPLICATION_TITLE,
} from './careers.constants';
import { detectCvType, sanitiseCvFileName } from './careers-cv';
import { newReference, RawApplication, SLUG_RE, validateApplication } from './careers-fields';
import { openApplicationPosting, PublicPosting, toPublicPosting } from './careers-views';

export interface CareersSettings {
  notifyEmails: string;
  retentionDays: number;
  talentPoolDays: number;
  ipHashSecret: string;
}

export interface UploadedCv {
  buffer: Buffer;
  originalname?: string;
  size?: number;
}

export interface ApplyInput {
  slug: string;
  body: Record<string, unknown>;
  file?: UploadedCv | null;
  ip?: string | null;
  userAgent?: string | null;
}

const DAY_MS = 24 * 3600 * 1000;

/** A posting the public may read and apply to: published, not deleted, not past its closing date. */
export function openPostingWhere(now = new Date()): Prisma.JobPostingWhereInput {
  return {
    status: JobPostingStatus.PUBLISHED,
    deletedAt: null,
    OR: [{ closesAt: null }, { closesAt: { gt: now } }],
  };
}

export function careersClosed(): NotFoundException {
  return new NotFoundException({ message: 'Applications are not being accepted right now.', code: 'careers_closed' });
}

function tooMany(retryAfterSeconds: number, message: string): HttpException {
  return new HttpException(
    { statusCode: 429, code: 'rate_limited', message, details: { retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)) } },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

function isUniqueOn(err: unknown, field: string): boolean {
  const e = err as { code?: string; meta?: { target?: unknown } };
  return e?.code === 'P2002' && String(e.meta?.target ?? '').includes(field);
}

/**
 * Public careers: the open postings and the application intake. The intake order is part of
 * the contract (plan §8.2): closed → honeypot → per-address-of-origin limit → human check →
 * fields → posting → CV → duplicate → per-e-mail cap, then the object, then the row.
 */
@Injectable()
export class CareersService {
  private readonly logger = new Logger(CareersService.name);
  private bucketReady = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly email: EmailService,
    private readonly redis: RedisService,
    private readonly realtime: RealtimeEventsService,
    private readonly flags: FeatureFlagsService,
    private readonly turnstile: TurnstileService,
    private readonly config: ConfigService,
  ) {}

  settings(): CareersSettings {
    const c = this.config.get<Partial<CareersSettings>>('careers') ?? {};
    return {
      notifyEmails: c.notifyEmails ?? 'support@talyasmart.com',
      retentionDays: c.retentionDays ?? 180,
      talentPoolDays: c.talentPoolDays ?? 730,
      ipHashSecret: c.ipHashSecret ?? '',
    };
  }

  accepting(): Promise<boolean> {
    return this.flags.isEnabled('careers');
  }

  async listPostings(): Promise<{ accepting: boolean; items: PublicPosting[] }> {
    const [accepting, rows] = await Promise.all([
      this.accepting(),
      this.prisma.jobPosting.findMany({
        where: openPostingWhere(),
        orderBy: [{ sortOrder: 'asc' }, { publishedAt: 'desc' }, { title: 'asc' }],
      }),
    ]);
    return { accepting, items: rows.map((p) => toPublicPosting(p, false)) };
  }

  async getPosting(slug: string): Promise<PublicPosting> {
    if (slug === OPEN_APPLICATION_SLUG) {
      if (await this.accepting()) return openApplicationPosting();
      throw new NotFoundException({ message: 'Posting not found', code: 'posting_not_found' });
    }
    const row = SLUG_RE.test(slug)
      ? await this.prisma.jobPosting.findFirst({ where: { slug, ...openPostingWhere() } })
      : null;
    if (!row) throw new NotFoundException({ message: 'Posting not found', code: 'posting_not_found' });
    return toPublicPosting(row, true);
  }

  async apply(input: ApplyInput): Promise<{ reference: string; receivedAt: string }> {
    // 1. Closed: nothing else is looked at (the guard has usually refused before the upload).
    if (!(await this.accepting())) throw careersClosed();

    const ip = input.ip || 'unknown';
    const body = input.body ?? {};

    // 2. Honeypot: a normal-looking answer, nothing stored. The hit still counts against the address.
    const fax = body.fax;
    if (typeof fax === 'string' ? fax.trim() !== '' : fax != null && fax !== '') {
      await this.hit(`rl:careers:apply:${ip}`, IP_LIMIT.windowSeconds);
      this.logger.warn('Careers application dropped: honeypot field filled');
      return { reference: newReference(), receivedAt: new Date().toISOString() };
    }

    // 3. Per client address.
    const ipHit = await this.hit(`rl:careers:apply:${ip}`, IP_LIMIT.windowSeconds);
    if (ipHit && ipHit.count > IP_LIMIT.max) {
      throw tooMany(ipHit.ttl, 'Too many applications from this network. Please try again later.');
    }

    // 4. Human check (a no-op while the Turnstile keys are not set).
    const token = typeof body.turnstileToken === 'string' ? body.turnstileToken : undefined;
    await this.turnstile.assertHuman(token, input.ip ?? undefined, 'careers');

    // 5. Fields (and that a CV is attached at all, so the form shows every missing field at once).
    const openApplication = input.slug === OPEN_APPLICATION_SLUG;
    const file = input.file && input.file.buffer && input.file.buffer.length > 0 ? input.file : null;
    const { value, errors } = validateApplication(body as RawApplication, { openApplication, hasCv: !!file });
    if (Object.keys(errors).length) {
      throw new BadRequestException({ message: 'Some answers need attention.', code: 'validation_failed', details: errors });
    }

    // 6. Posting: published and open.
    let posting: { id: string; title: string } | null = null;
    if (!openApplication) {
      posting = SLUG_RE.test(input.slug)
        ? await this.prisma.jobPosting.findFirst({
            where: { slug: input.slug, ...openPostingWhere() },
            select: { id: true, title: true },
          })
        : null;
      if (!posting) {
        throw new NotFoundException({ message: 'This role is not open for applications.', code: 'posting_not_found' });
      }
    }

    // 7. CV: the type comes from the bytes (multer already refused anything over 10 MB with 413).
    const cvType = detectCvType(file!.buffer, file!.originalname);
    if (!cvType) {
      throw new UnsupportedMediaTypeException({
        message: 'The CV must be a PDF or a Word (.docx) file.',
        code: 'unsupported_file',
        details: { cv: 'Upload a PDF or a .docx file.' },
      });
    }

    // 8. Same address, same role, within 60 days.
    const since = new Date(Date.now() - DUPLICATE_WINDOW_DAYS * DAY_MS);
    const target = this.targetWhere(posting?.id ?? null);
    if (await this.prisma.jobApplication.findFirst({ where: { ...target, email: value.email, createdAt: { gte: since } }, select: { id: true } })) {
      throw this.alreadyApplied();
    }

    // 9. Per e-mail address per day.
    const addrHit = await this.hit(`careers:apply:addr:${sha256(value.email)}`, ADDRESS_LIMIT.windowSeconds);
    if (addrHit && addrHit.count > ADDRESS_LIMIT.max) {
      throw tooMany(addrHit.ttl, 'Too many applications from this e-mail address today. Please try again later.');
    }

    // Writes: the object first, then the row. A failed row removes the object, so neither is left alone.
    const id = randomUUID();
    const sha = createHash('sha256').update(file!.buffer).digest('hex');
    const cvKey = `${id}/${sha.slice(0, 16)}.${cvType.ext}`;
    try {
      await this.ensureBucket();
      await this.storage.putPlatformObject(CAREERS_BUCKET, cvKey, file!.buffer, cvType.mime);
    } catch (err) {
      // Nothing was written to the database yet. The log names the key only, never the applicant.
      this.bucketReady = false;
      this.logger.error(`Careers: could not store a CV (${cvKey}): ${(err as { code?: string })?.code ?? (err as Error)?.message ?? err}`);
      throw new ServiceUnavailableException({
        message: 'We could not store your CV just now. Your answers are kept on this page; please try again in a few minutes.',
        code: 'storage_unavailable',
        details: { retryAfterSeconds: 60 },
      });
    }

    const now = new Date();
    const s = this.settings();
    const keepDays = value.talentPoolConsent ? s.talentPoolDays : s.retentionDays;
    const postingTitle = posting?.title ?? OPEN_APPLICATION_TITLE;
    let created: JobApplication;
    try {
      created = await this.insert({
        id,
        postingId: posting?.id ?? null,
        postingTitle,
        ...value,
        cvKey,
        cvFileName: sanitiseCvFileName(file!.originalname, cvType.ext),
        cvMime: cvType.mime,
        cvSize: file!.buffer.length,
        cvSha256: sha,
        consentNoticeAt: now,
        consentNoticeVersion: CAREERS_NOTICE_VERSION,
        retainUntil: new Date(now.getTime() + keepDays * DAY_MS),
        ipHash: this.ipHash(input.ip),
        userAgent: input.userAgent ? String(input.userAgent).slice(0, 300) : null,
      }, since);
    } catch (err) {
      await this.storage.removePlatformObject(CAREERS_BUCKET, cvKey).catch((e) =>
        this.logger.error(`Careers: could not remove the CV object of a failed application (${cvKey}): ${e?.message ?? e}`),
      );
      throw err;
    }

    this.logger.log(`Job application ${created.reference} received (${posting ? `posting ${posting.id}` : 'open application'})`);
    void this.notify(created).catch((e) => this.logger.warn(`Careers notifications failed for ${created.reference}: ${e?.message ?? e}`));
    return { reference: created.reference, receivedAt: created.createdAt.toISOString() };
  }

  private targetWhere(postingId: string | null): Prisma.JobApplicationWhereInput {
    return postingId ? { postingId } : { postingId: null, postingTitle: OPEN_APPLICATION_TITLE };
  }

  private alreadyApplied() {
    return new ConflictException({
      message: `You already applied for this role in the last ${DUPLICATE_WINDOW_DAYS} days. We will be in touch.`,
      code: 'already_applied',
    });
  }

  /**
   * The row and its first event, in one transaction. A transaction-scoped advisory lock on
   * (address, role) makes two simultaneous submissions of the same application one; a
   * reference collision is retried with a fresh one.
   */
  private async insert(data: Omit<Prisma.JobApplicationUncheckedCreateInput, 'reference'>, since: Date): Promise<JobApplication> {
    const lockKey = `careers:${data.email}:${data.postingId ?? 'open'}`;
    for (let attempt = 0; ; attempt++) {
      const reference = newReference();
      try {
        return await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
          const dup = await tx.jobApplication.findFirst({
            where: { ...this.targetWhere(data.postingId ?? null), email: data.email, createdAt: { gte: since } },
            select: { id: true },
          });
          if (dup) throw this.alreadyApplied();
          const row = await tx.jobApplication.create({ data: { ...data, reference } });
          await tx.jobApplicationEvent.create({
            data: { applicationId: row.id, kind: 'created', toStatus: row.status },
          });
          return row;
        });
      } catch (err) {
        if (attempt < 5 && isUniqueOn(err, 'reference')) continue;
        throw err;
      }
    }
  }

  private async ensureBucket() {
    if (this.bucketReady) return;
    await this.storage.ensurePlatformBucket(CAREERS_BUCKET);
    this.bucketReady = true;
  }

  /** Keyed hash of the client address; null when the server has no key to hash with. */
  private ipHash(ip: string | null | undefined): string | null {
    if (!ip) return null;
    const secret = this.settings().ipHashSecret || process.env.DB_CRED_ENC_KEY?.trim();
    if (!secret) return null;
    const key = this.settings().ipHashSecret ? secret : createHash('sha256').update(`careers-ip-hash:${secret}`).digest();
    return createHmac('sha256', key).update(ip).digest('hex');
  }

  /** Count a hit in a window; null when Redis is unavailable (the form stays usable). */
  private async hit(key: string, windowSeconds: number): Promise<{ count: number; ttl: number } | null> {
    try {
      const client = this.redis.getClient();
      const count = Number(await client.eval(COUNT_HIT, 1, key, String(windowSeconds)));
      const ttl = count > 1 ? Number(await client.ttl(key)) : windowSeconds;
      return { count, ttl: ttl > 0 ? ttl : windowSeconds };
    } catch {
      return null;
    }
  }

  /** After the commit, never failing the request: mails and the ROOT bell. */
  private async notify(app: JobApplication): Promise<void> {
    const s = this.settings();
    const consoleBase = (process.env.ADMIN_URL || this.config.get<string>('appUrl') || '').replace(/\/+$/, '');
    const websiteBase = (this.config.get<string>('websiteUrl') || 'https://basefyio.com').replace(/\/+$/, '');
    const receivedAt = app.createdAt.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';
    const recipients = s.notifyEmails.split(',').map((x) => x.trim()).filter(Boolean);
    for (const to of recipients) {
      this.email
        .sendJobApplicationNotification(to, {
          role: app.postingTitle,
          reference: app.reference,
          fullName: app.fullName,
          email: app.email,
          location: app.location,
          phone: app.phone,
          githubUrl: app.githubUrl,
          linkedinUrl: app.linkedinUrl,
          websiteUrl: app.websiteUrl,
          talentPoolConsent: app.talentPoolConsent,
          receivedAt,
          consoleUrl: `${consoleBase}/console/careers?application=${app.id}`,
        })
        .catch((e) => this.logger.warn(`Careers: notification mail for ${app.reference} failed: ${e?.message ?? e}`));
    }
    this.email
      .sendJobApplicationReceived(app.email, {
        fullName: app.fullName,
        role: app.postingTitle,
        reference: app.reference,
        privacyUrl: `${websiteBase}/careers/privacy`,
      }, { locale: app.locale })
      .catch((e) => this.logger.warn(`Careers: confirmation mail for ${app.reference} failed: ${e?.message ?? e}`));

    const roots = await this.prisma.user.findMany({ where: { role: UserRole.ROOT }, select: { id: true } });
    if (!roots.length) return;
    // No name or address in the payload: bell rows are not removed when an application is erased.
    await this.realtime.publish({
      entityType: 'job_application',
      action: 'created',
      entityId: app.id,
      userIds: roots.map((r) => r.id),
      payload: { reference: app.reference, postingTitle: app.postingTitle, postingId: app.postingId },
    });
  }
}

function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

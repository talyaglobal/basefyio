import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import {
  JobApplication,
  JobApplicationStatus,
  JobEmploymentType,
  JobPosting,
  JobPostingStatus,
  JobWorkMode,
  Prisma,
} from '@prisma/client';
import type { Readable } from 'stream';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { FeatureFlagsService } from '../features/feature-flags.service';
import { CAREERS_BUCKET, OPEN_APPLICATION_SLUG } from './careers.constants';
import { openPostingWhere } from './careers.service';
import { SLUG_RE, slugify } from './careers-fields';
import { toApplicationDetail, toApplicationRow } from './careers-views';

export interface PostingInput {
  slug?: string;
  title?: string;
  team?: string;
  location?: string | null;
  workMode?: JobWorkMode | null;
  employmentType?: JobEmploymentType;
  compensation?: string | null;
  summary?: string;
  about?: string;
  responsibilities?: string;
  requirements?: string;
  niceToHave?: string | null;
  offer?: string | null;
  sortOrder?: number;
  closesAt?: string | null;
}

export interface ApplicationsQuery {
  status?: JobApplicationStatus;
  /** A posting id, or `open` for the general application. */
  postingId?: string;
  q?: string;
  cursor?: string;
  limit?: number;
}

const TEXT_FIELDS = ['title', 'team', 'location', 'compensation', 'summary', 'about', 'responsibilities', 'requirements', 'niceToHave', 'offer'] as const;
const NULLABLE = new Set(['location', 'compensation', 'niceToHave', 'offer']);

/** The fields publishing needs; `location` is satisfied by a location or the REMOTE work mode. */
export function missingForPublish(p: Pick<JobPosting, 'title' | 'summary' | 'team' | 'location' | 'workMode' | 'about' | 'responsibilities' | 'requirements' | 'closesAt'>, now = new Date()): string[] {
  const missing: string[] = [];
  const blank = (v: string | null | undefined) => !v || !v.trim();
  if (blank(p.title)) missing.push('title');
  if (blank(p.summary)) missing.push('summary');
  if (blank(p.team)) missing.push('team');
  if (blank(p.location) && p.workMode !== JobWorkMode.REMOTE) missing.push('location');
  if (blank(p.about)) missing.push('about');
  if (blank(p.responsibilities)) missing.push('responsibilities');
  if (blank(p.requirements)) missing.push('requirements');
  if (p.closesAt && p.closesAt.getTime() <= now.getTime()) missing.push('closesAt');
  return missing;
}

function incomplete(missing: string[]) {
  return new BadRequestException({
    message: `Fill in before publishing: ${missing.join(', ')}.`,
    code: 'posting_incomplete',
    details: { missing },
  });
}

/**
 * Root console side of careers: postings (draft → published → closed, soft delete) and
 * applications (review, notes, the CV, erasure). Routes are root only (controller guards).
 */
@Injectable()
export class CareersAdminService {
  private readonly logger = new Logger(CareersAdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly flags: FeatureFlagsService,
  ) {}

  // ── Summary and switch ────────────────────────────────────────────────────

  async summary() {
    const now = new Date();
    const [accepting, newApplications, publishedPostings, expiredApplications] = await Promise.all([
      this.flags.isEnabled('careers'),
      this.prisma.jobApplication.count({ where: { status: JobApplicationStatus.NEW } }),
      this.prisma.jobPosting.count({ where: openPostingWhere(now) }),
      this.prisma.jobApplication.count({ where: { retainUntil: { lt: now } } }),
    ]);
    return { accepting, newApplications, publishedPostings, expiredApplications };
  }

  async setAccepting(enabled: boolean) {
    const flags = await this.flags.set('careers', enabled);
    return { accepting: flags.careers };
  }

  // ── Postings ──────────────────────────────────────────────────────────────

  async listPostings() {
    const rows = await this.prisma.jobPosting.findMany({
      where: { deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
    });
    const counts = await this.prisma.jobApplication.groupBy({
      by: ['postingId', 'status'],
      where: { postingId: { in: rows.map((r) => r.id) } },
      _count: { _all: true },
    });
    return { items: rows.map((p) => this.withCounts(p, counts)) };
  }

  async getPosting(id: string) {
    const p = await this.findPosting(id);
    const counts = await this.prisma.jobApplication.groupBy({
      by: ['postingId', 'status'],
      where: { postingId: id },
      _count: { _all: true },
    });
    return this.withCounts(p, counts);
  }

  private withCounts(p: JobPosting, counts: Array<{ postingId: string | null; status: JobApplicationStatus; _count: { _all: number } }>) {
    let applicationCount = 0;
    let newCount = 0;
    for (const c of counts) {
      if (c.postingId !== p.id) continue;
      applicationCount += c._count._all;
      if (c.status === JobApplicationStatus.NEW) newCount += c._count._all;
    }
    return { ...p, applicationCount, newCount, missingForPublish: missingForPublish(p) };
  }

  private async findPosting(id: string): Promise<JobPosting> {
    const p = await this.prisma.jobPosting.findFirst({ where: { id, deletedAt: null } });
    if (!p) throw new NotFoundException({ message: 'Posting not found', code: 'posting_not_found' });
    return p;
  }

  private cleanInput(input: PostingInput): Prisma.JobPostingUncheckedUpdateInput {
    const data: Record<string, unknown> = {};
    for (const f of TEXT_FIELDS) {
      if (input[f] === undefined) continue;
      const v = input[f] == null ? '' : String(input[f]).replace(/\r\n?/g, '\n').trim();
      data[f] = NULLABLE.has(f) && !v ? null : v;
    }
    if (input.workMode !== undefined) data.workMode = input.workMode ?? null;
    if (input.employmentType !== undefined) data.employmentType = input.employmentType;
    if (input.sortOrder !== undefined) data.sortOrder = input.sortOrder;
    if (input.closesAt !== undefined) data.closesAt = input.closesAt ? new Date(input.closesAt) : null;
    return data as Prisma.JobPostingUncheckedUpdateInput;
  }

  private checkSlug(slug: string) {
    if (!SLUG_RE.test(slug)) {
      throw new BadRequestException({
        message: 'The slug may use lower-case letters, digits and hyphens (at most 120).',
        code: 'invalid_slug',
        details: { slug: 'Use lower-case letters, digits and hyphens.' },
      });
    }
    if (slug === OPEN_APPLICATION_SLUG) {
      throw new BadRequestException({ message: `"${OPEN_APPLICATION_SLUG}" is reserved.`, code: 'slug_reserved', details: { slug: 'This slug is reserved.' } });
    }
  }

  /** A free slug for a title: `backend-engineer`, then `backend-engineer-2`, … (deleted rows keep theirs). */
  private async freeSlug(base: string): Promise<string> {
    let root = slugify(base);
    if (root === OPEN_APPLICATION_SLUG) root = `${root}-role`;
    const taken = new Set(
      (await this.prisma.jobPosting.findMany({ where: { slug: { startsWith: root } }, select: { slug: true } })).map((r) => r.slug),
    );
    if (!taken.has(root)) return root;
    for (let i = 2; ; i++) {
      const candidate = `${root.slice(0, 115)}-${i}`;
      if (!taken.has(candidate)) return candidate;
    }
  }

  async createPosting(input: PostingInput) {
    const data = this.cleanInput(input) as Prisma.JobPostingUncheckedCreateInput;
    if (!data.title) throw new BadRequestException({ message: 'A title is required.', code: 'validation_failed', details: { title: 'Enter a title.' } });
    let slug: string;
    if (input.slug) {
      slug = input.slug.trim();
      this.checkSlug(slug);
    } else {
      slug = await this.freeSlug(String(data.title));
    }
    try {
      const row = await this.prisma.jobPosting.create({
        data: {
          ...data,
          team: data.team ?? '',
          summary: data.summary ?? '',
          about: data.about ?? '',
          responsibilities: data.responsibilities ?? '',
          requirements: data.requirements ?? '',
          slug,
          status: JobPostingStatus.DRAFT,
        },
      });
      return this.getPosting(row.id);
    } catch (err) {
      throw this.slugConflict(err);
    }
  }

  private slugConflict(err: unknown) {
    const e = err as { code?: string; meta?: { target?: unknown } };
    if (e?.code === 'P2002' && String(e.meta?.target ?? '').includes('slug')) {
      return new ConflictException({ message: 'Another posting already uses this slug.', code: 'slug_taken', details: { slug: 'Already in use.' } });
    }
    return err;
  }

  async updatePosting(id: string, input: PostingInput) {
    const current = await this.findPosting(id);
    const data = this.cleanInput(input);
    if (input.slug !== undefined && input.slug.trim() !== current.slug) {
      if (current.status !== JobPostingStatus.DRAFT) {
        throw new BadRequestException({
          message: 'The slug can only change while the posting is a draft (its public address is in use).',
          code: 'slug_locked',
          details: { slug: 'Locked after publishing.' },
        });
      }
      const slug = input.slug.trim();
      this.checkSlug(slug);
      data.slug = slug;
    }
    if (data.title !== undefined && !data.title) {
      throw new BadRequestException({ message: 'A title is required.', code: 'validation_failed', details: { title: 'Enter a title.' } });
    }
    if (current.status === JobPostingStatus.PUBLISHED) {
      // A live posting must stay complete.
      const missing = missingForPublish({ ...current, ...(data as Partial<JobPosting>) });
      if (missing.length) throw incomplete(missing);
    }
    try {
      await this.prisma.jobPosting.update({ where: { id }, data });
    } catch (err) {
      throw this.slugConflict(err);
    }
    return this.getPosting(id);
  }

  /** Soft delete: the public page answers 404, applications keep their title snapshot. */
  async deletePosting(id: string) {
    await this.findPosting(id);
    await this.prisma.jobPosting.update({ where: { id }, data: { deletedAt: new Date() } });
    return { deleted: true };
  }

  async publishPosting(id: string) {
    const p = await this.findPosting(id);
    if (p.status === JobPostingStatus.PUBLISHED) return this.getPosting(id);
    const missing = missingForPublish(p);
    if (missing.length) throw incomplete(missing);
    await this.prisma.jobPosting.update({
      where: { id },
      data: { status: JobPostingStatus.PUBLISHED, publishedAt: p.publishedAt ?? new Date(), closedAt: null },
    });
    this.logger.log(`Careers posting ${id} published`);
    return this.getPosting(id);
  }

  async closePosting(id: string) {
    const p = await this.findPosting(id);
    if (p.status !== JobPostingStatus.PUBLISHED) {
      throw new BadRequestException({ message: 'Only a published posting can be closed.', code: 'invalid_transition' });
    }
    await this.prisma.jobPosting.update({ where: { id }, data: { status: JobPostingStatus.CLOSED, closedAt: new Date() } });
    return this.getPosting(id);
  }

  async reopenPosting(id: string) {
    const p = await this.findPosting(id);
    if (p.status !== JobPostingStatus.CLOSED) {
      throw new BadRequestException({ message: 'Only a closed posting can be reopened; publish a draft instead.', code: 'invalid_transition' });
    }
    const missing = missingForPublish(p);
    if (missing.length) throw incomplete(missing);
    await this.prisma.jobPosting.update({ where: { id }, data: { status: JobPostingStatus.PUBLISHED, closedAt: null } });
    return this.getPosting(id);
  }

  // ── Applications ──────────────────────────────────────────────────────────

  async listApplications(query: ApplicationsQuery) {
    const limit = Math.min(Math.max(Math.trunc(query.limit ?? 25) || 25, 1), 100);
    const q = (query.q ?? '').trim().slice(0, 200);
    const search: Prisma.JobApplicationWhereInput = q
      ? {
          OR: [
            { fullName: { contains: q, mode: 'insensitive' } },
            { email: { contains: q, mode: 'insensitive' } },
            { reference: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {};
    const postingWhere: Prisma.JobApplicationWhereInput =
      query.postingId === 'open' ? { postingId: null } : query.postingId ? { postingId: query.postingId } : {};
    const statusWhere: Prisma.JobApplicationWhereInput = query.status ? { status: query.status } : {};

    const rows = await this.prisma.jobApplication.findMany({
      where: { AND: [statusWhere, postingWhere, search] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
    });
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;

    // Counters follow the posting filter and the search, so a chip shows what a click lists:
    // one key per status (0 when none) plus `total`.
    const byStatus = await this.prisma.jobApplication.groupBy({
      by: ['status'],
      where: { AND: [postingWhere, search] },
      _count: { _all: true },
    });
    const counts: Record<string, number> = {};
    for (const st of Object.values(JobApplicationStatus)) counts[st] = 0;
    let total = 0;
    for (const g of byStatus) {
      counts[g.status] = g._count._all;
      total += g._count._all;
    }
    counts.total = total;
    return {
      items: page.map(toApplicationRow),
      nextCursor: hasMore ? page[page.length - 1].id : null,
      counts,
    };
  }

  private async findApplication(id: string): Promise<JobApplication> {
    const a = await this.prisma.jobApplication.findUnique({ where: { id } });
    if (!a) throw new NotFoundException({ message: 'Application not found', code: 'application_not_found' });
    return a;
  }

  async getApplication(id: string) {
    const a = await this.findApplication(id);
    const events = await this.prisma.jobApplicationEvent.findMany({
      where: { applicationId: id },
      orderBy: { createdAt: 'asc' },
      select: { id: true, kind: true, fromStatus: true, toStatus: true, body: true, actorName: true, createdAt: true },
    });
    return { ...toApplicationDetail(a), events };
  }

  private async actorName(userId: string): Promise<string | null> {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true, email: true } });
    if (!u) return null;
    return ([u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email || '').slice(0, 160) || null;
  }

  async updateApplication(id: string, actorUserId: string, input: { status?: JobApplicationStatus; rating?: number | null }) {
    const a = await this.findApplication(id);
    const actorName = await this.actorName(actorUserId);
    const data: Prisma.JobApplicationUpdateInput = {};
    const events: Prisma.JobApplicationEventCreateManyInput[] = [];
    if (input.status !== undefined && input.status !== a.status) {
      data.status = input.status;
      events.push({ applicationId: id, kind: 'status', fromStatus: a.status, toStatus: input.status, actorUserId, actorName });
    }
    if (input.rating !== undefined && input.rating !== a.rating) {
      data.rating = input.rating;
      events.push({ applicationId: id, kind: 'rating', body: input.rating == null ? null : String(input.rating), actorUserId, actorName });
    }
    if (events.length) {
      await this.prisma.$transaction([
        this.prisma.jobApplication.update({ where: { id }, data }),
        this.prisma.jobApplicationEvent.createMany({ data: events }),
      ]);
    }
    return this.getApplication(id);
  }

  async addNote(id: string, actorUserId: string, body: string) {
    await this.findApplication(id);
    const text = String(body ?? '').replace(/\r\n?/g, '\n').trim();
    if (!text) throw new BadRequestException({ message: 'The note is empty.', code: 'validation_failed', details: { body: 'Write a note.' } });
    await this.prisma.jobApplicationEvent.create({
      data: { applicationId: id, kind: 'note', body: text, actorUserId, actorName: await this.actorName(actorUserId) },
    });
    return this.getApplication(id);
  }

  /** The stored CV, for the download route. Type and name come from what intake decided, never the client. */
  async openCv(id: string): Promise<{ stream: Readable; size: number | null; mime: string; fileName: string }> {
    const a = await this.findApplication(id);
    if (!a.cvKey) throw new NotFoundException({ message: 'This application has no CV.', code: 'cv_not_found' });
    try {
      const { stream, stat } = await this.storage.getPlatformObject(CAREERS_BUCKET, a.cvKey);
      return {
        stream,
        size: typeof stat?.size === 'number' ? stat.size : null,
        mime: a.cvMime || 'application/octet-stream',
        fileName: a.cvFileName || `${a.reference}.${a.cvKey.split('.').pop() || 'bin'}`,
      };
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'NoSuchKey' || code === 'NotFound') {
        throw new NotFoundException({ message: 'The CV file is missing from storage.', code: 'cv_not_found' });
      }
      throw err;
    }
  }

  /**
   * Erasure: the stored CV first, then the row (its events go with it). If the object cannot be
   * removed the row stays, so the erasure can be retried and no file is left without a record.
   */
  async deleteApplication(id: string) {
    const a = await this.findApplication(id);
    await this.erase(a);
    this.logger.log(`Careers application ${a.reference} erased`);
    return { deleted: true };
  }

  private async erase(a: Pick<JobApplication, 'id' | 'cvKey'>) {
    if (a.cvKey) {
      try {
        await this.storage.removePlatformObject(CAREERS_BUCKET, a.cvKey);
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code !== 'NoSuchKey' && code !== 'NotFound' && code !== 'NoSuchBucket') {
          this.logger.error(`Careers: could not remove CV ${a.cvKey}: ${(err as Error)?.message ?? err}`);
          throw new ServiceUnavailableException({
            message: 'The CV could not be removed from storage; nothing was deleted. Try again.',
            code: 'storage_unavailable',
          });
        }
      }
    }
    await this.prisma.jobApplication.deleteMany({ where: { id: a.id } });
  }

  /** Deletes every application past its retention date (CV, events, row). Never scheduled: ROOT presses it. */
  async purgeExpired() {
    const now = new Date();
    let deleted = 0;
    let failed = 0;
    const skip = new Set<string>();
    for (;;) {
      const batch = await this.prisma.jobApplication.findMany({
        where: { retainUntil: { lt: now }, ...(skip.size ? { id: { notIn: [...skip] } } : {}) },
        select: { id: true, cvKey: true },
        take: 100,
        orderBy: { retainUntil: 'asc' },
      });
      if (!batch.length) break;
      for (const a of batch) {
        try {
          await this.erase(a);
          deleted++;
        } catch {
          failed++;
          skip.add(a.id);
        }
      }
    }
    this.logger.log(`Careers: purged ${deleted} expired application(s)${failed ? `, ${failed} failed` : ''}`);
    // `failed` (additive): applications whose CV could not be removed; they stay for the next run.
    return { deleted, failed };
  }
}

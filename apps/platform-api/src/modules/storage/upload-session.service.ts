import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import type { Prisma, StorageUploadSession } from '@prisma/client';
import type { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service';
import { QuotaService } from '../billing/quota.service';
import { RedisService } from '../redis/redis.service';
import { StorageService } from './storage.service';
import { StorageAccessService } from './storage-access.service';
import { StorageCaller, isPrivileged, ownerMeta, ownerTag } from './storage-caller';
import { StorageCatalogService } from './storage-catalog.service';
import { BucketLimitsService, violationException } from './bucket-limits.service';
import { contentViolation } from './bucket-limits';
import { downloadOnlyHeaders } from './storage-public-safety';
import { assertWritableObjectPath } from './object-path';
import { coded } from '../../common/errors/coded';

/** S3 and compatible stores require every part but the last to be at least this large. */
export const MIN_CHUNK_BYTES = 5 * 1024 * 1024;
/** Upper bound on one chunk; also the most memory one PATCH can hold. */
export const MAX_CHUNK_BYTES = 64 * 1024 * 1024;
/** Media type a chunk must be sent as — anything else is refused before the body is read. */
export const CHUNK_CONTENT_TYPE = 'application/offset+octet-stream';

const LOCK_TTL_SECONDS = 60;
/**
 * The per-team lock held from the quota check at complete until the assembled object is counted
 * (#451): parallel completes are serialised, so each one sees the growth of the ones before it.
 * Generous TTL (assembling a large object can take a while); released in `finally`.
 */
const COMPLETE_LOCK_TTL_SECONDS = 300;
/** How long a complete waits for another complete of the same team before going on without the lock. */
export const COMPLETE_LOCK_WAIT_MS = 5_000;
/** At most one "lock busy" warning per team in this window. */
const LOCK_BUSY_LOG_INTERVAL_MS = 60_000;
const COMPLETE_LOCK_POLL_MS = 100;
/** Deletes the lock only while it still holds our token (never another holder's after a TTL expiry). */
const RELEASE_LOCK_LUA = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const FINISHED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const EXPIRE_BATCH = 200;

export interface UploadPart {
  part: number;
  etag: string;
  size: number;
}

export interface CreateUploadSessionInput {
  path: string;
  size: number;
  contentType?: string;
  chunkSize?: number;
}

/** What clients see of a session. */
export interface UploadSessionView {
  id: string;
  bucket: string;
  path: string;
  offset: number;
  size: number;
  chunkSize: number;
  contentType: string;
  status: string;
  expiresAt: string;
}

export interface CompletedUpload {
  name: string;
  size: number;
  contentType: string;
  lastModified: Date;
  etag?: string;
  sessionId: string;
}

/** 409 that also tells the client where the server actually is. */
export class UploadOffsetMismatchException extends ConflictException {
  constructor(readonly offset: number) {
    super({ statusCode: 409, message: 'Upload offset mismatch; resume from the offset in Upload-Offset', offset });
  }
}

function positive(raw: unknown, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Reads a raw request body into memory, stopping at `maxBytes`. Only used for
 * chunk uploads, whose size is bounded by the session's chunk size.
 */
export function readRawBody(req: Request, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if ((req as any).readableEnded) {
      reject(new BadRequestException('Request body was already consumed'));
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        settle(() => {
          reject(new PayloadTooLargeException(`Chunk exceeds ${maxBytes} bytes`));
          req.destroy();
        });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => settle(() => resolve(Buffer.concat(chunks))));
    req.on('error', (err) => settle(() => reject(err)));
    req.on('aborted', () => settle(() => reject(new BadRequestException(coded('STORAGE_UPLOAD_ABORTED', 'Upload aborted by the client')))));
  });
}

/**
 * Resumable uploads: a session is one native multipart upload on the store.
 * Chunks arrive as PATCH bodies with an Upload-Offset, each becomes a part,
 * and `complete` assembles them server-side — nothing is ever spooled here.
 * The session row is the source of truth for the parts the store has
 * acknowledged; a Redis lock serialises concurrent PATCHes on one session.
 */
@Injectable()
export class UploadSessionService {
  private readonly logger = new Logger(UploadSessionService.name);
  readonly defaultChunkBytes: number;
  readonly maxTotalBytes: number;
  readonly ttlMs: number;
  /** STORAGE_RESUMABLE_RESERVE: open sessions' declared bytes count against the plan quota at open. */
  readonly reserveQuota: boolean;
  /** STORAGE_RESUMABLE_MAX_OPEN: open sessions per project; 0 = no cap. */
  readonly maxOpenPerProject: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly redis: RedisService,
    private readonly quota: QuotaService,
    private readonly storage: StorageService,
    private readonly access: StorageAccessService,
    @Optional() private readonly catalog?: StorageCatalogService,
    @Optional() private readonly limits?: BucketLimitsService,
  ) {
    const chunkMb = positive(this.config.get('storage.resumable.chunkMb'), 8);
    this.defaultChunkBytes = Math.min(MAX_CHUNK_BYTES, Math.max(MIN_CHUNK_BYTES, Math.floor(chunkMb * 1024 * 1024)));
    this.maxTotalBytes = Math.floor(positive(this.config.get('storage.resumable.maxMb'), 5120) * 1024 * 1024);
    this.ttlMs = Math.floor(positive(this.config.get('storage.resumable.ttlHours'), 24) * 60 * 60 * 1000);
    this.reserveQuota = this.config.get('storage.resumable.reserveQuota') === true;
    this.maxOpenPerProject = Math.floor(positive(this.config.get('storage.resumable.maxOpenPerProject'), 0));
  }

  // ── Lifecycle ───────────────────────────────────────────

  async createUploadSession(
    projectId: string,
    caller: StorageCaller,
    dashboardUserId: string | undefined,
    bucket: string,
    input: CreateUploadSessionInput,
  ): Promise<UploadSessionView> {
    const path = String(input?.path ?? '').replace(/^\/+/, '');
    if (!path || path.endsWith('/')) throw new BadRequestException(coded('STORAGE_UPLOAD_NAME_REQUIRED', 'path must name a file'));
    // Same rule as the other write paths (StorageService): no `.`/`..` segment, NUL or backslash, at most 1024 bytes.
    assertWritableObjectPath(path, 'path');

    const size = Number(input?.size);
    if (!Number.isInteger(size) || size <= 0) {
      throw new BadRequestException(coded('STORAGE_UPLOAD_EMPTY', 'size must be a positive integer (use the regular upload for empty files)'));
    }
    if (size > this.maxTotalBytes) {
      const mb = Math.floor(this.maxTotalBytes / (1024 * 1024));
      throw new PayloadTooLargeException(coded('STORAGE_RESUMABLE_TOO_LARGE', `size exceeds the resumable upload limit of ${mb} MB`, { max: mb }));
    }

    const chunkSize = this.chunkSizeFor(size, input?.chunkSize);
    const contentType = (input?.contentType || 'application/octet-stream').slice(0, 255);

    const { project, minioBucket } = await this.storage.resolveBucket(projectId, dashboardUserId, bucket);
    // The declared size and type are binding: chunks can never take the file past `size`.
    await this.limits?.assertUpload(projectId, bucket, { size, contentType });
    await this.assertOpenCap(projectId);
    await this.quota.assertCanUploadStorage(project.teamId, size + (await this.reservedBytes(project.teamId)));

    // The single-request upload's overwrite rule; checked again on complete against the object
    // present then, since another user may write the key while the session is open.
    await this.assertCanWriteOver(projectId, caller, bucket, minioBucket, path);

    const uploadId = await this.storage.beginMultipart(minioBucket, path, {
      'Content-Type': contentType,
      ...ownerMeta(caller),
      ...downloadOnlyHeaders(contentType),
    });

    let row: StorageUploadSession;
    try {
      row = await this.prisma.storageUploadSession.create({
        data: {
          projectId,
          bucket,
          objectKey: path,
          contentType,
          totalSize: BigInt(size),
          chunkSize,
          uploadId,
          parts: [],
          ownerSub: ownerTag(caller) ?? null,
          callerKind: caller.kind,
          expiresAt: new Date(Date.now() + this.ttlMs),
        },
      });
    } catch (err) {
      // No row means no sweep will ever find this multipart upload: drop it now.
      await this.storage.abortMultipart(minioBucket, path, uploadId).catch(() => undefined);
      throw err;
    }
    this.logger.log(`Upload session ${row.id} opened for "${path}" in "${minioBucket}" (${size} bytes, chunk ${chunkSize})`);
    return this.view(row);
  }

  /**
   * Open (active) sessions in a bucket the caller may resume (#261): all of them
   * for the service key and the dashboard, only their own for a signed-in user.
   */
  async listSessions(
    projectId: string,
    caller: StorageCaller,
    dashboardUserId: string | undefined,
    bucket: string,
  ): Promise<UploadSessionView[]> {
    await this.storage.resolveProject(projectId, dashboardUserId);
    const rows = await this.prisma.storageUploadSession.findMany({
      where: {
        projectId,
        bucket,
        status: 'active',
        ...(isPrivileged(caller) ? {} : { ownerSub: caller.kind === 'authenticated' ? caller.sub ?? '__none__' : '__none__' }),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map((r) => this.view(r));
  }

  async getSession(
    projectId: string,
    caller: StorageCaller,
    dashboardUserId: string | undefined,
    bucket: string,
    sessionId: string,
  ): Promise<UploadSessionView> {
    await this.storage.resolveProject(projectId, dashboardUserId);
    const row = await this.loadOwned(projectId, bucket, sessionId, caller);
    return this.view(row);
  }

  async appendChunk(
    projectId: string,
    caller: StorageCaller,
    dashboardUserId: string | undefined,
    bucket: string,
    sessionId: string,
    offset: number,
    body: Buffer,
  ): Promise<UploadSessionView> {
    if (!Number.isInteger(offset) || offset < 0) {
      throw new BadRequestException('Upload-Offset must be a non-negative integer');
    }
    const { project } = await this.storage.resolveProject(projectId, dashboardUserId).then((p) => ({ project: p }));

    const lockKey = `storage:upsess:${sessionId}`;
    let locked = false;
    try {
      const ok = await this.redis.getClient().set(lockKey, '1', 'EX', LOCK_TTL_SECONDS, 'NX');
      locked = ok === 'OK';
    } catch (err: any) {
      throw new ServiceUnavailableException(coded('STORAGE_UPLOAD_COORDINATION', `Upload coordination unavailable: ${err?.message ?? err}`, { reason: err?.message ?? err }));
    }
    if (!locked) throw new ConflictException(coded('STORAGE_UPLOAD_CHUNK_BUSY', 'Another chunk of this upload is in flight; retry shortly'));

    try {
      const row = await this.loadOwned(projectId, bucket, sessionId, caller);
      this.assertActive(row);

      const uploaded = Number(row.uploadedSize);
      const total = Number(row.totalSize);
      if (offset !== uploaded) throw new UploadOffsetMismatchException(uploaded);

      const len = body.length;
      if (len === 0) throw new BadRequestException('Empty chunk');
      if (len > row.chunkSize) throw new PayloadTooLargeException(`Chunk exceeds the session chunk size of ${row.chunkSize} bytes`);
      if (offset + len > total) throw new BadRequestException('Chunk runs past the declared size');
      const isLast = offset + len === total;
      if (!isLast && len !== row.chunkSize) {
        throw new BadRequestException(`Every chunk except the last must be exactly ${row.chunkSize} bytes`);
      }

      // The first chunk carries the file's first bytes: checked against the allowed-type list as the
      // single-request uploads check them, so the declared type alone does not pass it (#8).
      if (offset === 0 && this.limits) {
        const mismatch = contentViolation(row.bucket, await this.limits.get(projectId, row.bucket), body, row.contentType);
        if (mismatch) throw violationException(mismatch);
      }

      const partNumber = Math.floor(offset / row.chunkSize) + 1;
      const minioBucket = await this.storage.resolveProjectBucket(project, bucket);
      const etag = await this.storage.putPart(minioBucket, row.objectKey, row.uploadId, partNumber, body);

      const parts = [...this.parts(row), { part: partNumber, etag, size: len }];
      const updated = await this.prisma.storageUploadSession.updateMany({
        where: { id: row.id, uploadedSize: row.uploadedSize, status: 'active' },
        data: { uploadedSize: BigInt(offset + len), parts: parts as unknown as Prisma.InputJsonValue },
      });
      if (updated.count !== 1) throw new UploadOffsetMismatchException(uploaded);

      return this.view({ ...row, uploadedSize: BigInt(offset + len), parts: parts as unknown as Prisma.JsonValue });
    } finally {
      try {
        await this.redis.getClient().del(lockKey);
      } catch {
        /* the lock expires on its own */
      }
    }
  }

  async complete(
    projectId: string,
    caller: StorageCaller,
    dashboardUserId: string | undefined,
    bucket: string,
    sessionId: string,
  ): Promise<CompletedUpload> {
    const project = await this.storage.resolveProject(projectId, dashboardUserId);
    const row = await this.loadOwned(projectId, bucket, sessionId, caller);
    if (row.status === 'completed') {
      const done = await this.assembled(row, await this.storage.resolveProjectBucket(project, bucket));
      if (done) return done;
    }
    this.assertActive(row);

    const uploaded = Number(row.uploadedSize);
    const total = Number(row.totalSize);
    if (uploaded !== total) {
      throw new BadRequestException(coded('STORAGE_UPLOAD_INCOMPLETE', `Upload incomplete: ${uploaded} of ${total} bytes received`, { uploaded, total }));
    }

    const minioBucket = await this.storage.resolveProjectBucket(project, bucket);
    const parts = this.parts(row)
      .slice()
      .sort((a, b) => a.part - b.part)
      .map((p) => ({ part: p.part, etag: p.etag }));
    try {
      await this.assertCanWriteOver(projectId, caller, bucket, minioBucket, row.objectKey);
    } catch (err) {
      if (err instanceof ForbiddenException) {
        await this.storage.abortMultipart(minioBucket, row.objectKey, row.uploadId).catch(() => undefined);
        await this.prisma.storageUploadSession.update({ where: { id: row.id }, data: { status: 'aborted' } });
      }
      throw err;
    }
    // The quota again, as it stands now: the check at open saw none of the sessions completed
    // since, so parallel sessions could otherwise each pass it and together overshoot the plan.
    // Held under a per-team lock until the growth is recorded, so parallel completes see each other;
    // a lock still busy after the wait (or no Redis) only drops the serialisation, never the check.
    // A refusal leaves the session open; the caller can free space and complete again.
    const release = await this.lockTeamCompletes(project.teamId);
    let stat: Awaited<ReturnType<StorageService['statObjectIn']>>;
    try {
      await this.quota.assertCanUploadStorage(project.teamId, total);
      const replaced = await this.storage.statObjectIn(minioBucket, row.objectKey);
      try {
        await this.storage.finishMultipart(minioBucket, row.objectKey, row.uploadId, parts);
      } catch (err: any) {
        // An earlier complete of this session assembled the file and was cut off before it could say so.
        const done = err?.code === 'NoSuchUpload' ? await this.assembled(row, minioBucket) : null;
        if (!done) throw err;
        await this.prisma.storageUploadSession.update({ where: { id: row.id }, data: { status: 'completed' } });
        return done;
      }

      stat = await this.storage.statObjectIn(minioBucket, row.objectKey);
      if (!stat) throw new InternalServerErrorException(coded('STORAGE_UPLOAD_READ_BACK_FAILED', 'The assembled object could not be read back'));
      if (stat.size !== total) {
        throw new InternalServerErrorException(coded('STORAGE_UPLOAD_ASSEMBLY_MISMATCH', `Assembled object is ${stat.size} bytes, expected ${total}`, { size: stat.size, expected: total }));
      }

      await this.storage.recordGrowth(project, stat.size, replaced?.size);
    } finally {
      await release();
    }
    await this.prisma.storageUploadSession.update({ where: { id: row.id }, data: { status: 'completed' } });
    this.logger.log(`Upload session ${row.id} completed: "${row.objectKey}" (${stat.size} bytes)`);
    // The assembled object reaches the catalog like a single-request upload does.
    await this.catalog?.recordUpload(
      projectId,
      bucket,
      row.objectKey,
      stat,
      stat.metaData?.['content-type'] || row.contentType,
      row.ownerSub ? { 'x-amz-meta-owner': row.ownerSub } : undefined,
    );
    return {
      name: row.objectKey,
      size: stat.size,
      contentType: stat.metaData?.['content-type'] || row.contentType,
      lastModified: stat.lastModified,
      etag: stat.etag,
      sessionId: row.id,
    };
  }

  /**
   * The file an earlier complete of this session made, or null when it is not there any more (or
   * another file took its name). A client that lost the answer asks again and must get it, not an error.
   */
  private async assembled(row: StorageUploadSession, minioBucket: string): Promise<CompletedUpload | null> {
    const stat = await this.storage.statObjectIn(minioBucket, row.objectKey);
    // The store keeps whole seconds.
    const older = !!stat && stat.lastModified.getTime() + 1000 < row.createdAt.getTime();
    if (!stat || older || stat.size !== Number(row.totalSize)) return null;
    return {
      name: row.objectKey,
      size: stat.size,
      contentType: stat.metaData?.['content-type'] || row.contentType,
      lastModified: stat.lastModified,
      etag: stat.etag,
      sessionId: row.id,
    };
  }

  /**
   * Takes the team's complete lock, waiting up to COMPLETE_LOCK_WAIT_MS. When another complete still
   * holds it past the wait, or Redis is unavailable, the complete goes on without it: the quota is
   * still checked again, only not serialised with the other completes (the behaviour before #451),
   * so a busy team is never refused because of the lock. Returns the release.
   */
  private async lockTeamCompletes(teamId: string): Promise<() => Promise<void>> {
    const key = `storage:upcomplete:${teamId}`;
    const token = randomUUID();
    const deadline = Date.now() + COMPLETE_LOCK_WAIT_MS;
    for (;;) {
      let ok: unknown;
      try {
        ok = await this.redis.getClient().set(key, token, 'EX', COMPLETE_LOCK_TTL_SECONDS, 'NX');
      } catch (err: any) {
        this.logger.warn(`complete lock unavailable, completing without it: ${err?.message ?? err}`);
        return async () => undefined;
      }
      if (ok === 'OK') {
        return async () => {
          try {
            await this.redis.getClient().eval(RELEASE_LOCK_LUA, 1, key, token);
          } catch {
            /* the lock expires on its own */
          }
        };
      }
      if (Date.now() >= deadline) {
        this.warnLockBusy(teamId);
        return async () => undefined;
      }
      await new Promise((r) => setTimeout(r, COMPLETE_LOCK_POLL_MS));
    }
  }

  /** When each team last logged a busy complete lock (one line per team per minute). */
  private readonly lockBusyLoggedAt = new Map<string, number>();

  private warnLockBusy(teamId: string): void {
    const now = Date.now();
    const last = this.lockBusyLoggedAt.get(teamId);
    if (last !== undefined && now - last < LOCK_BUSY_LOG_INTERVAL_MS) return;
    if (this.lockBusyLoggedAt.size >= 1_000) this.lockBusyLoggedAt.clear();
    this.lockBusyLoggedAt.set(teamId, now);
    this.logger.warn(
      `complete lock of team ${teamId} still held after ${COMPLETE_LOCK_WAIT_MS} ms; completing without it (quota still checked)`,
    );
  }

  async abort(
    projectId: string,
    caller: StorageCaller,
    dashboardUserId: string | undefined,
    bucket: string,
    sessionId: string,
  ): Promise<void> {
    const project = await this.storage.resolveProject(projectId, dashboardUserId);
    const row = await this.loadOwned(projectId, bucket, sessionId, caller);
    if (row.status !== 'active') return;
    const minioBucket = await this.storage.resolveProjectBucket(project, bucket);
    await this.storage.abortMultipart(minioBucket, row.objectKey, row.uploadId);
    await this.prisma.storageUploadSession.update({ where: { id: row.id }, data: { status: 'aborted' } });
  }

  // ── Housekeeping ────────────────────────────────────────

  /**
   * Hourly: abort the multipart upload behind every session past its TTL and
   * forget finished sessions after a week. Idempotent, so running on more than
   * one instance is harmless.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async expireStaleSessions(now: Date = new Date()): Promise<{ expired: number; purged: number }> {
    let expired = 0;
    let purged = 0;
    try {
      const stale = await this.prisma.storageUploadSession.findMany({
        where: { status: 'active', expiresAt: { lt: now } },
        take: EXPIRE_BATCH,
      });
      for (const row of stale) {
        try {
          const project = await this.prisma.project.findUnique({
            where: { id: row.projectId },
            select: { id: true, slug: true, storagePrefix: true },
          });
          if (project) {
            // Same ownership check as every route: a session never aborts in another project's bucket.
            const minioBucket = await this.storage.resolveProjectBucket(project, row.bucket);
            await this.storage.abortMultipart(minioBucket, row.objectKey, row.uploadId);
          }
        } catch (err: any) {
          this.logger.warn(`Could not abort multipart upload for session ${row.id}: ${err?.message ?? err}`);
        }
        const res = await this.prisma.storageUploadSession.updateMany({
          where: { id: row.id, status: 'active' },
          data: { status: 'expired' },
        });
        expired += res.count;
      }
      const old = await this.prisma.storageUploadSession.deleteMany({
        where: { status: { not: 'active' }, updatedAt: { lt: new Date(now.getTime() - FINISHED_RETENTION_MS) } },
      });
      purged = old.count;
      if (expired || purged) this.logger.log(`Upload sessions: ${expired} expired, ${purged} purged`);
    } catch (err: any) {
      this.logger.warn(`Upload session sweep failed: ${err?.message ?? err}`);
    }
    return { expired, purged };
  }

  // ── Helpers ─────────────────────────────────────────────

  /** Default or requested chunk, clamped to what the store accepts; a small file is one chunk. */
  chunkSizeFor(size: number, requested?: number): number {
    if (size <= MIN_CHUNK_BYTES) return size;
    const want = Number.isFinite(Number(requested)) && Number(requested) > 0 ? Math.floor(Number(requested)) : this.defaultChunkBytes;
    const clamped = Math.min(MAX_CHUNK_BYTES, Math.max(MIN_CHUNK_BYTES, want));
    return Math.min(clamped, size);
  }

  /** STORAGE_RESUMABLE_MAX_OPEN: refuse a new session once the project has this many open ones. */
  private async assertOpenCap(projectId: string): Promise<void> {
    if (this.maxOpenPerProject <= 0) return;
    const open = await this.prisma.storageUploadSession.count({
      where: { projectId, status: 'active', expiresAt: { gt: new Date() } },
    });
    if (open >= this.maxOpenPerProject) {
      throw new HttpException(
        coded('STORAGE_UPLOAD_SESSIONS_LIMIT', `This project already has ${open} open resumable uploads (limit ${this.maxOpenPerProject}); complete or abort one first`, { open, max: this.maxOpenPerProject }),
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * STORAGE_RESUMABLE_RESERVE: declared bytes of the team's open sessions, which the store
   * already holds parts for (or soon will) without the usage counter knowing. 0 when off.
   */
  private async reservedBytes(teamId: string): Promise<number> {
    if (!this.reserveQuota) return 0;
    const projects = await this.prisma.project.findMany({ where: { teamId }, select: { id: true } });
    if (projects.length === 0) return 0;
    const agg = await this.prisma.storageUploadSession.aggregate({
      where: { projectId: { in: projects.map((p) => p.id) }, status: 'active', expiresAt: { gt: new Date() } },
      _sum: { totalSize: true },
    });
    return Number(agg._sum.totalSize ?? 0);
  }

  private parts(row: StorageUploadSession): UploadPart[] {
    const raw = row.parts;
    return Array.isArray(raw) ? (raw as unknown as UploadPart[]) : [];
  }

  private view(row: StorageUploadSession): UploadSessionView {
    return {
      id: row.id,
      bucket: row.bucket,
      path: row.objectKey,
      offset: Number(row.uploadedSize),
      size: Number(row.totalSize),
      chunkSize: row.chunkSize,
      contentType: row.contentType,
      status: row.status,
      expiresAt: row.expiresAt.toISOString(),
    };
  }

  private assertActive(row: StorageUploadSession): void {
    if (row.status !== 'active') {
      throw new GoneException(coded('STORAGE_UPLOAD_SESSION_CLOSED', `Upload session is ${row.status}`, { status: row.status }));
    }
    if (row.expiresAt.getTime() < Date.now()) {
      throw new GoneException(coded('STORAGE_UPLOAD_SESSION_EXPIRED', 'Upload session has expired'));
    }
  }

  /** The session, provided it belongs to this project and bucket and the caller may touch it. */
  private assertCanWriteOver(
    projectId: string,
    caller: StorageCaller,
    bucket: string,
    minioBucket: string,
    key: string,
  ): Promise<void> {
    return this.access.assertCanWriteOver(
      caller,
      projectId,
      bucket,
      key,
      () => this.storage.statObjectIn(minioBucket, key),
      async () => !(await this.storage.bucketIsPublic(minioBucket)),
    );
  }

  private async loadOwned(
    projectId: string,
    bucket: string,
    sessionId: string,
    caller: StorageCaller,
  ): Promise<StorageUploadSession> {
    const row = await this.prisma.storageUploadSession.findUnique({ where: { id: sessionId } });
    if (!row || row.projectId !== projectId || row.bucket !== bucket) {
      throw new NotFoundException(coded('STORAGE_UPLOAD_SESSION_NOT_FOUND', 'Upload session not found'));
    }
    if (isPrivileged(caller)) return row;
    if (caller.kind === 'authenticated' && row.ownerSub && row.ownerSub === caller.sub) return row;
    throw new ForbiddenException(coded('STORAGE_UPLOAD_SESSION_OTHER_USER', 'This upload session belongs to another user'));
  }
}

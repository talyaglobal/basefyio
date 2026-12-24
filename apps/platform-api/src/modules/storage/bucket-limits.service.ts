import { Injectable, Logger, Optional, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectRlsRunner } from '../project-db/project-rls-runner';
import { sameBucketName } from './bucket-names';
import { StorageCatalogService } from './storage-catalog.service';
import {
  BucketLimits,
  BucketLimitsPatch,
  BucketLimitViolation,
  applyLimitsPatch,
  checkUpload,
} from './bucket-limits';
import { coded } from '../../common/errors/coded';

/** The Nest exception for a refused upload, with the bucket's limit in the message. */
export function violationException(v: BucketLimitViolation): PayloadTooLargeException | UnsupportedMediaTypeException {
  const refusal = coded(v.code, v.message, v.details);
  return v.status === 413 ? new PayloadTooLargeException(refusal) : new UnsupportedMediaTypeException(refusal);
}

/**
 * Where a bucket's upload limits live and how every upload route asks for
 * them. The platform table `storage_bucket_limits` is the source of truth;
 * the project's `storage.buckets` catalog row (Supabase layout) is kept in
 * step for projects with the Supabase-compatible surface, and is read as a
 * fallback for buckets whose limits only exist there (an import from Supabase).
 */
@Injectable()
export class BucketLimitsService {
  private readonly logger = new Logger(BucketLimitsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly catalog?: StorageCatalogService,
    @Optional() private readonly runner?: ProjectRlsRunner,
  ) {}

  /** The bucket's limits, or null when it has none. */
  async get(projectId: string, bucket: string): Promise<BucketLimits | null> {
    const row = await this.rowOf(projectId, bucket);
    if (row) return this.fromRow(row);
    return this.fromCatalog(projectId, bucket);
  }

  /** Limits of every bucket of a project that has a platform row, by bucket name. */
  async forProject(projectId: string): Promise<Map<string, BucketLimits>> {
    const rows = await this.prisma.storageBucketLimit.findMany({ where: { projectId } });
    return new Map(rows.map((r) => [r.bucket, this.fromRow(r)]));
  }

  /** Applies a patch (undefined fields kept) and returns the result. Existing files are never re-checked. */
  async set(projectId: string, bucket: string, patch: BucketLimitsPatch, updatedBy?: string): Promise<BucketLimits> {
    if (patch.fileSizeLimit === undefined && patch.allowedMimeTypes === undefined) {
      return (await this.get(projectId, bucket)) ?? { fileSizeLimit: null, allowedMimeTypes: null };
    }
    const next = applyLimitsPatch(await this.get(projectId, bucket), patch);
    // Kept under the name the row already has, so one bucket never holds two sets of limits.
    const name = (await this.rowOf(projectId, bucket))?.bucket ?? bucket;
    const data = {
      fileSizeLimit: next.fileSizeLimit === null ? null : BigInt(next.fileSizeLimit),
      allowedMimeTypes: next.allowedMimeTypes ?? [],
      updatedBy: updatedBy ?? null,
    };
    await this.prisma.storageBucketLimit.upsert({
      where: { projectId_bucket: { projectId, bucket: name } },
      create: { projectId, bucket: name, ...data },
      update: data,
    });
    // Best effort and gated on the Supabase switch inside the catalog service.
    await this.catalog
      ?.updateBucket(projectId, bucket, {
        fileSizeLimit: next.fileSizeLimit,
        allowedMimeTypes: next.allowedMimeTypes,
      })
      .catch((err: any) => this.logger.warn(`Catalog limits of ${bucket} not written: ${err?.message ?? err}`));
    return next;
  }

  /** The bucket's row, under whichever spelling of its name it is kept; the exact one first. */
  private async rowOf(projectId: string, bucket: string) {
    const exact = await this.prisma.storageBucketLimit.findUnique({ where: { projectId_bucket: { projectId, bucket } } });
    if (exact) return exact;
    const rows = await this.prisma.storageBucketLimit.findMany({ where: { projectId } });
    return rows.find((r) => sameBucketName(r.bucket, bucket)) ?? null;
  }

  /** Drops the row of a deleted bucket, so a new bucket of the same name starts without limits. */
  async remove(projectId: string, bucket: string): Promise<void> {
    const row = await this.rowOf(projectId, bucket).catch(() => null);
    await this.prisma.storageBucketLimit
      .deleteMany({ where: { projectId, bucket: { in: [...new Set([bucket, row?.bucket ?? bucket])] } } })
      .catch((err: any) => this.logger.warn(`Limits of deleted bucket ${bucket} not removed: ${err?.message ?? err}`));
  }

  /** The refusal for an upload, or null when the bucket accepts it. */
  async check(
    projectId: string,
    bucket: string,
    upload: { size?: number; contentType?: string | null },
  ): Promise<{ limits: BucketLimits | null; violation: BucketLimitViolation | null }> {
    const limits = await this.get(projectId, bucket);
    return { limits, violation: checkUpload(bucket, limits, upload) };
  }

  /** {@link check}, throwing 413 / 415. Returns the limits so a streamed body can be capped. */
  async assertUpload(
    projectId: string,
    bucket: string,
    upload: { size?: number; contentType?: string | null },
  ): Promise<BucketLimits | null> {
    const { limits, violation } = await this.check(projectId, bucket, upload);
    if (violation) throw violationException(violation);
    return limits;
  }

  private fromRow(row: { fileSizeLimit: bigint | null; allowedMimeTypes: string[] }): BucketLimits {
    return {
      fileSizeLimit: row.fileSizeLimit === null ? null : Number(row.fileSizeLimit),
      allowedMimeTypes: row.allowedMimeTypes.length ? row.allowedMimeTypes : null,
    };
  }

  /** Limits recorded only in the project's catalog; read only when the Supabase switch is on. */
  private async fromCatalog(projectId: string, bucket: string): Promise<BucketLimits | null> {
    if (!this.catalog || !this.runner) return null;
    if (!(await this.runner.supabaseCompatEnabled(projectId).catch(() => false))) return null;
    const row = await this.catalog.getBucketIfAvailable(projectId, bucket);
    if (!row) return null;
    const size = row.file_size_limit === null || row.file_size_limit === undefined ? null : Number(row.file_size_limit);
    const types = Array.isArray(row.allowed_mime_types) && row.allowed_mime_types.length ? row.allowed_mime_types : null;
    if ((size === null || !Number.isFinite(size) || size <= 0) && !types) return null;
    return { fileSizeLimit: size !== null && Number.isFinite(size) && size > 0 ? size : null, allowedMimeTypes: types };
  }
}

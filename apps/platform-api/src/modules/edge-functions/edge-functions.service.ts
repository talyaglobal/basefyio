import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { EdgeFunctionsGatesService, FunctionsCapability } from './edge-functions-gates.service';
import { functionsAccess } from './edge-functions-access';
import {
  AUTH_MODES,
  FUNCTIONS_BUCKET,
  FUNCTION_SLUG_RE,
  FunctionAuthMode,
  KEEP_VERSIONS,
  MAX_FUNCTIONS_PER_PROJECT,
  RESERVED_FUNCTION_SLUGS,
  VERSION_STATUS,
} from './edge-functions.constants';
import { ArchiveError, validateFunctionArchive } from './function-archive';
import { FUNCTION_RUNTIME, FunctionRuntime } from './function-runtime';

export interface EdgeFunctionView {
  id: string;
  slug: string;
  name: string;
  authMode: string;
  enabled: boolean;
  activeVersion: number | null;
  /** Path the function will answer on once a runtime serves it. */
  path: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface EdgeFunctionVersionView {
  id: string;
  number: number;
  status: string;
  active: boolean;
  sourceSha256: string;
  sourceSize: number;
  fileCount: number;
  unpackedSize: number;
  entrypoint: string;
  bundleSha256: string | null;
  buildLog: string | null;
  createdAt: Date;
  builtAt: Date | null;
}

export interface DeployOptions {
  activate?: boolean;
  authMode?: unknown;
  name?: unknown;
}

type FunctionRow = {
  id: string;
  projectId: string;
  slug: string;
  name: string;
  authMode: string;
  enabled: boolean;
  activeVersionId: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
};

type VersionRow = {
  id: string;
  number: number;
  status: string;
  sourceKey: string;
  sourceSha256: string;
  sourceSize: number;
  fileCount: number;
  unpackedSize: number;
  entrypoint: string;
  bundleKey: string | null;
  bundleSha256: string | null;
  buildLog: string | null;
  createdAt: Date;
  builtAt: Date | null;
};

export function validateSlug(raw: unknown): string {
  const slug = typeof raw === 'string' ? raw.trim() : '';
  if (!FUNCTION_SLUG_RE.test(slug)) {
    throw new BadRequestException(
      'A function name must be 1 to 63 characters: lower-case letters, digits, "-" and "_", starting with a letter or digit.',
    );
  }
  if (RESERVED_FUNCTION_SLUGS.has(slug)) throw new BadRequestException(`"${slug}" is a reserved name.`);
  return slug;
}

function validateAuthMode(raw: unknown, fallback: FunctionAuthMode): FunctionAuthMode {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw === 'string' && (AUTH_MODES as readonly string[]).includes(raw)) return raw as FunctionAuthMode;
  throw new BadRequestException(`authMode must be one of ${AUTH_MODES.join(', ')}.`);
}

function validateName(raw: unknown, fallback: string): string {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'string' || !raw.trim() || raw.trim().length > 120) {
    throw new BadRequestException('name must be 1 to 120 characters.');
  }
  return raw.trim();
}

/** The control plane of Functions: functions, versions and their artefacts. No route returns an object key. */
@Injectable()
export class EdgeFunctionsService {
  private readonly logger = new Logger(EdgeFunctionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gates: EdgeFunctionsGatesService,
    private readonly storage: StorageService,
    @Inject(FUNCTION_RUNTIME) private readonly runtime: FunctionRuntime,
  ) {}

  /** Every route: gates 1-2 (404), the caller's access, then gates 3-4 (403). */
  private async open(projectId: string, userId: string | undefined, manage: boolean): Promise<void> {
    await this.gates.assertPlatformOpen();
    await functionsAccess(this.prisma, projectId, userId, manage);
    await this.gates.assertProjectOpen(projectId);
  }

  /** The deploy route checks this before it reads the upload body. */
  async assertCanDeploy(projectId: string, userId: string | undefined): Promise<void> {
    await this.open(projectId, userId, true);
  }

  /** What the dashboard reads to decide whether to show Functions at all. */
  async capability(projectId: string, userId: string | undefined): Promise<FunctionsCapability & { runtime: string | null }> {
    const platform = await this.gates.platformOpen();
    if (platform) return { available: false, blockedBy: platform, runtime: null };
    await functionsAccess(this.prisma, projectId, userId, false);
    const cap = await this.gates.evaluate(projectId);
    return { ...cap, runtime: cap.available ? this.runtime.kind : null };
  }

  private async findLive(projectId: string, slug: string): Promise<FunctionRow> {
    const fn = (await this.prisma.edgeFunction.findFirst({ where: { projectId, slug, deletedAt: null } })) as FunctionRow | null;
    if (!fn) throw new NotFoundException('Function not found');
    return fn;
  }

  private async view(fn: FunctionRow): Promise<EdgeFunctionView> {
    let activeVersion: number | null = null;
    if (fn.activeVersionId) {
      const v = await this.prisma.edgeFunctionVersion.findFirst({
        where: { id: fn.activeVersionId, functionId: fn.id },
        select: { number: true },
      });
      activeVersion = v?.number ?? null;
    }
    return {
      id: fn.id,
      slug: fn.slug,
      name: fn.name,
      authMode: fn.authMode,
      enabled: fn.enabled,
      activeVersion,
      path: `/functions/v1/${fn.slug}`,
      createdAt: fn.createdAt,
      updatedAt: fn.updatedAt,
    };
  }

  private versionView(v: VersionRow, activeVersionId: string | null): EdgeFunctionVersionView {
    return {
      id: v.id,
      number: v.number,
      status: v.status,
      active: v.id === activeVersionId,
      sourceSha256: v.sourceSha256,
      sourceSize: v.sourceSize,
      fileCount: v.fileCount,
      unpackedSize: v.unpackedSize,
      entrypoint: v.entrypoint,
      bundleSha256: v.bundleSha256,
      buildLog: v.buildLog,
      createdAt: v.createdAt,
      builtAt: v.builtAt,
    };
  }

  async list(projectId: string, userId: string | undefined): Promise<EdgeFunctionView[]> {
    await this.open(projectId, userId, false);
    const rows = (await this.prisma.edgeFunction.findMany({
      where: { projectId, deletedAt: null },
      orderBy: { slug: 'asc' },
    })) as FunctionRow[];
    return Promise.all(rows.map((r) => this.view(r)));
  }

  async get(projectId: string, rawSlug: string, userId: string | undefined): Promise<EdgeFunctionView> {
    await this.open(projectId, userId, false);
    return this.view(await this.findLive(projectId, validateSlug(rawSlug)));
  }

  /** Create, or restore a soft-deleted function of the same slug. Called by POST and by the first deploy. */
  private async createRow(
    projectId: string,
    slug: string,
    input: { name?: unknown; authMode?: unknown },
    userId: string | undefined,
    conflictIfExists: boolean,
  ): Promise<FunctionRow> {
    const existing = (await this.prisma.edgeFunction.findUnique({
      where: { projectId_slug: { projectId, slug } },
    })) as FunctionRow | null;
    if (existing && !existing.deletedAt) {
      if (conflictIfExists) throw new ConflictException(`A function named "${slug}" already exists.`);
      return existing;
    }
    const count = await this.prisma.edgeFunction.count({ where: { projectId, deletedAt: null } });
    if (count >= MAX_FUNCTIONS_PER_PROJECT) {
      throw new BadRequestException(`A project can have at most ${MAX_FUNCTIONS_PER_PROJECT} functions.`);
    }
    const name = validateName(input.name, slug);
    const authMode = validateAuthMode(input.authMode, 'key');
    if (existing) {
      return (await this.prisma.edgeFunction.update({
        where: { id: existing.id },
        data: { name, authMode, enabled: true, activeVersionId: null, deletedAt: null, createdBy: userId ?? null },
      })) as FunctionRow;
    }
    try {
      return (await this.prisma.edgeFunction.create({
        data: { projectId, slug, name, authMode, createdBy: userId ?? null },
      })) as FunctionRow;
    } catch (err: any) {
      if (err?.code === 'P2002') {
        if (conflictIfExists) throw new ConflictException(`A function named "${slug}" already exists.`);
        return this.findLive(projectId, slug);
      }
      throw err;
    }
  }

  async create(
    projectId: string,
    body: { slug?: unknown; name?: unknown; authMode?: unknown },
    userId: string | undefined,
  ): Promise<EdgeFunctionView> {
    await this.open(projectId, userId, true);
    const slug = validateSlug(body?.slug);
    return this.view(await this.createRow(projectId, slug, body ?? {}, userId, true));
  }

  async update(
    projectId: string,
    rawSlug: string,
    body: { name?: unknown; authMode?: unknown; enabled?: unknown },
    userId: string | undefined,
  ): Promise<EdgeFunctionView> {
    await this.open(projectId, userId, true);
    const fn = await this.findLive(projectId, validateSlug(rawSlug));
    const data: Record<string, unknown> = {};
    if (body?.name !== undefined) data.name = validateName(body.name, fn.name);
    if (body?.authMode !== undefined) data.authMode = validateAuthMode(body.authMode, fn.authMode as FunctionAuthMode);
    if (body?.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') throw new BadRequestException('enabled must be true or false.');
      data.enabled = body.enabled;
    }
    const updated = (await this.prisma.edgeFunction.update({ where: { id: fn.id }, data })) as FunctionRow;
    return this.view(updated);
  }

  /** Soft delete: the function stops answering; its versions stay until the project is removed. */
  async remove(projectId: string, rawSlug: string, userId: string | undefined): Promise<{ deleted: true }> {
    await this.open(projectId, userId, true);
    const fn = await this.findLive(projectId, validateSlug(rawSlug));
    await this.prisma.edgeFunction.update({
      where: { id: fn.id },
      data: { deletedAt: new Date(), enabled: false, activeVersionId: null },
    });
    return { deleted: true };
  }

  async versions(projectId: string, rawSlug: string, userId: string | undefined): Promise<EdgeFunctionVersionView[]> {
    await this.open(projectId, userId, false);
    const fn = await this.findLive(projectId, validateSlug(rawSlug));
    const rows = (await this.prisma.edgeFunctionVersion.findMany({
      where: { functionId: fn.id, projectId },
      orderBy: { number: 'desc' },
    })) as VersionRow[];
    return rows.map((v) => this.versionView(v, fn.activeVersionId));
  }

  /** Point the function at one of its READY versions; also how a rollback is done. */
  async activate(
    projectId: string,
    rawSlug: string,
    rawNumber: string | number,
    userId: string | undefined,
  ): Promise<EdgeFunctionView> {
    await this.open(projectId, userId, true);
    const fn = await this.findLive(projectId, validateSlug(rawSlug));
    const number = Number(rawNumber);
    if (!Number.isInteger(number) || number < 1) throw new BadRequestException('The version must be a positive whole number.');
    const version = (await this.prisma.edgeFunctionVersion.findFirst({
      where: { functionId: fn.id, projectId, number },
    })) as VersionRow | null;
    if (!version) throw new NotFoundException('Version not found');
    if (version.status !== VERSION_STATUS.READY) {
      throw new ConflictException(`Version ${number} is ${version.status}; only a READY version can be activated.`);
    }
    const updated = (await this.prisma.edgeFunction.update({
      where: { id: fn.id },
      data: { activeVersionId: version.id },
    })) as FunctionRow;
    return this.view(updated);
  }

  /**
   * Store an upload as a new immutable version, ask the runtime to build it, activate it when it is
   * READY (unless `activate` is false) and keep the newest KEEP_VERSIONS versions.
   */
  async deploy(
    projectId: string,
    rawSlug: string,
    archive: Buffer,
    options: DeployOptions,
    userId: string | undefined,
  ): Promise<{ function: EdgeFunctionView; version: EdgeFunctionVersionView }> {
    await this.open(projectId, userId, true);
    const slug = validateSlug(rawSlug);

    let validated;
    try {
      validated = validateFunctionArchive(archive);
    } catch (err) {
      if (err instanceof ArchiveError) {
        throw new HttpException({ statusCode: err.status, code: err.code, message: err.message }, err.status);
      }
      throw err;
    }

    const fn = await this.createRow(projectId, slug, { name: options.name, authMode: options.authMode }, userId, false);
    if (options.authMode !== undefined && options.authMode !== fn.authMode) {
      await this.prisma.edgeFunction.update({
        where: { id: fn.id },
        data: { authMode: validateAuthMode(options.authMode, fn.authMode as FunctionAuthMode) },
      });
    }

    const versionId = randomUUID();
    const sourceKey = `${projectId}/${fn.id}/${versionId}.tar.gz`;
    try {
      await this.storage.ensurePlatformBucket(FUNCTIONS_BUCKET);
      await this.storage.putPlatformObjectStream(FUNCTIONS_BUCKET, sourceKey, Readable.from(validated.stored.bytes), 'application/gzip');
    } catch (err: any) {
      this.logger.error(`Function artefact upload failed for project ${projectId}: ${err?.message ?? err}`);
      throw new ServiceUnavailableException('The upload could not be stored. Nothing was deployed; try again.');
    }

    let version: VersionRow | null = null;
    for (let attempt = 0; attempt < 3 && !version; attempt++) {
      const last = await this.prisma.edgeFunctionVersion.findFirst({
        where: { functionId: fn.id },
        orderBy: { number: 'desc' },
        select: { number: true },
      });
      try {
        version = (await this.prisma.edgeFunctionVersion.create({
          data: {
            id: versionId,
            functionId: fn.id,
            projectId,
            number: (last?.number ?? 0) + 1,
            sourceKey,
            // The stored artefact is the re-packed archive, never the upload (T9).
            sourceSha256: validated.stored.sha256,
            sourceSize: validated.stored.size,
            fileCount: validated.fileCount,
            unpackedSize: validated.unpackedSize,
            entrypoint: validated.entrypoint,
            status: VERSION_STATUS.BUILDING,
            createdBy: userId ?? null,
          },
        })) as VersionRow;
      } catch (err: any) {
        if (err?.code !== 'P2002') throw err; // a concurrent deploy took the number: try the next one
      }
    }
    if (!version) {
      await this.storage.removePlatformObject(FUNCTIONS_BUCKET, sourceKey).catch(() => undefined);
      throw new ConflictException('Another deploy of this function is in progress; try again.');
    }

    const result = await this.runtime
      .build({
        projectId,
        functionId: fn.id,
        slug,
        versionId: version.id,
        versionNumber: version.number,
        sourceSha256: validated.stored.sha256,
        entrypoint: validated.entrypoint,
      })
      .catch((err: any) => ({ status: 'FAILED' as const, log: `The build could not be started: ${err?.message ?? err}` }));

    version = (await this.prisma.edgeFunctionVersion.update({
      where: { id: version.id },
      data: {
        status: result.status === 'READY' ? VERSION_STATUS.READY : VERSION_STATUS.FAILED,
        buildLog: String(result.log ?? '').slice(0, 64 * 1024),
        bundleKey: result.status === 'READY' ? (result as any).bundleKey ?? null : null,
        bundleSha256: result.status === 'READY' ? (result as any).bundleSha256 ?? null : null,
        builtAt: new Date(),
      },
    })) as VersionRow;

    let current = (await this.prisma.edgeFunction.findUnique({ where: { id: fn.id } })) as FunctionRow;
    if (version.status === VERSION_STATUS.READY && options.activate !== false) {
      current = (await this.prisma.edgeFunction.update({
        where: { id: fn.id },
        data: { activeVersionId: version.id },
      })) as FunctionRow;
    }

    await this.prune(fn.id, current.activeVersionId);
    return { function: await this.view(current), version: this.versionView(version, current.activeVersionId) };
  }

  /** Remove versions past the newest KEEP_VERSIONS, never the active one, artefacts first. */
  private async prune(functionId: string, activeVersionId: string | null): Promise<void> {
    const rows = (await this.prisma.edgeFunctionVersion.findMany({
      where: { functionId },
      orderBy: { number: 'desc' },
      select: { id: true, sourceKey: true, bundleKey: true },
    })) as Array<{ id: string; sourceKey: string; bundleKey: string | null }>;
    const old = rows.slice(KEEP_VERSIONS).filter((r) => r.id !== activeVersionId);
    for (const r of old) {
      try {
        await this.storage.removePlatformObject(FUNCTIONS_BUCKET, r.sourceKey);
        if (r.bundleKey) await this.storage.removePlatformObject(FUNCTIONS_BUCKET, r.bundleKey);
        await this.prisma.edgeFunctionVersion.delete({ where: { id: r.id } });
      } catch (err: any) {
        this.logger.warn(`Old function version ${r.id} not removed yet: ${err?.message ?? err}`);
      }
    }
  }
}

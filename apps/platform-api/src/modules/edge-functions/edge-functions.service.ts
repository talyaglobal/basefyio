import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { Readable } from 'stream';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { EdgeFunctionsGatesService, FunctionsCapability } from './edge-functions-gates.service';
import { functionsAccess } from './edge-functions-access';
import { FunctionTriggersService } from './function-triggers.service';
import {
  AUTH_MODES,
  FUNCTIONS_BUCKET,
  FUNCTION_SLUG_RE,
  FunctionAuthMode,
  ARTEFACT_QUOTA_CODE,
  KEEP_VERSIONS,
  MAX_BUNDLE_BYTES,
  MAX_FUNCTIONS_PER_PROJECT,
  MAX_PROJECT_ARTEFACT_BYTES,
  RESERVED_FUNCTION_SLUGS,
  VERSION_STATUS,
} from './edge-functions.constants';
import { ArchiveError, validateFunctionArchive } from './function-archive';
import { FUNCTION_RUNTIME, FunctionRuntime } from './function-runtime';
import { DEPLOY_SLOT_TTL_MS, DeployGuard } from './deploy-guard';
import { FunctionLimitsService } from './function-limits';
import { auditFunctions } from './functions-audit';
import { FunctionCorsOptions, FunctionRateLimitOptions, invokeOptionsOf, parseCorsOptions, parseRateLimitOptions, parseRedirectSchemes } from './function-invoke-options';
import { coded } from '../../common/errors/coded';

export interface EdgeFunctionView {
  id: string;
  slug: string;
  name: string;
  authMode: string;
  enabled: boolean;
  activeVersion: number | null;
  /** Path the function will answer on once a runtime serves it. */
  path: string;
  /** Invocation options (Stage 15); null = the platform's defaults. */
  cors: FunctionCorsOptions | null;
  rateLimit: FunctionRateLimitOptions | null;
  /** Custom URL schemes a redirect may send on the shared origin (M6b); null = none. */
  redirectSchemes: string[] | null;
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
  invokeOptions?: unknown;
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
  bundleSize?: number | null;
  buildLog: string | null;
  createdAt: Date;
  builtAt: Date | null;
};

export function validateSlug(raw: unknown): string {
  const slug = typeof raw === 'string' ? raw.trim() : '';
  if (!FUNCTION_SLUG_RE.test(slug)) {
    throw new BadRequestException(
      coded('FUNCTION_NAME_INVALID', 'A function name must be 1 to 63 characters: lower-case letters, digits, "-" and "_", starting with a letter or digit.'),
    );
  }
  if (RESERVED_FUNCTION_SLUGS.has(slug)) throw new BadRequestException(coded('FUNCTION_NAME_RESERVED', `"${slug}" is a reserved name.`, { name: slug }));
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
    throw new BadRequestException(coded('FUNCTION_DISPLAY_NAME_INVALID', 'name must be 1 to 120 characters.'));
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
    @Optional() private readonly deployGuard: DeployGuard = new DeployGuard(),
    @Optional() private readonly limits?: FunctionLimitsService,
    @Optional() private readonly triggers?: FunctionTriggersService,
  ) {}

  /** One deploy per project at a time and an hourly budget (R11.3); the caller releases the slot. */
  acquireDeploySlot(projectId: string): Promise<() => Promise<void>> {
    return this.deployGuard.acquire(projectId);
  }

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
    if (!fn) throw new NotFoundException(coded('FUNCTION_NOT_FOUND', 'Function not found'));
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
      ...invokeOptionsOf(fn.invokeOptions),
      createdAt: fn.createdAt,
      updatedAt: fn.updatedAt,
    };
  }

  private versionView(v: VersionRow, activeVersionId: string | null): EdgeFunctionVersionView {
    // A deploy ends within its slot's lifetime; a build still open after that was cut off (the API restarted).
    const interrupted = v.status === VERSION_STATUS.BUILDING && Date.now() - v.createdAt.getTime() > DEPLOY_SLOT_TTL_MS;
    return {
      id: v.id,
      number: v.number,
      status: interrupted ? VERSION_STATUS.FAILED : v.status,
      active: v.id === activeVersionId,
      sourceSha256: v.sourceSha256,
      sourceSize: v.sourceSize,
      fileCount: v.fileCount,
      unpackedSize: v.unpackedSize,
      entrypoint: v.entrypoint,
      bundleSha256: v.bundleSha256,
      buildLog: interrupted ? 'The build was interrupted; deploy again.' : v.buildLog,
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
      if (conflictIfExists) throw new ConflictException(coded('FUNCTION_NAME_TAKEN', `A function named "${slug}" already exists.`, { name: slug }));
      return existing;
    }
    const count = await this.prisma.edgeFunction.count({ where: { projectId, deletedAt: null } });
    if (count >= MAX_FUNCTIONS_PER_PROJECT) {
      throw new BadRequestException(coded('FUNCTION_LIMIT', `A project can have at most ${MAX_FUNCTIONS_PER_PROJECT} functions.`, { max: MAX_FUNCTIONS_PER_PROJECT }));
    }
    const planMax = this.limits ? (await this.limits.forProject(projectId)).functions : MAX_FUNCTIONS_PER_PROJECT;
    if (count >= planMax) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'FUNCTIONS_PLAN_LIMIT',
        message: `This plan allows ${planMax} functions per project. Delete one or upgrade the plan.`, details: { max: planMax },
      });
    }
    const name = validateName(input.name, slug);
    const authMode = validateAuthMode(input.authMode, 'key');
    if (existing) {
      return (await this.prisma.edgeFunction.update({
        where: { id: existing.id },
        // A new function with the slug starts empty: not with the CORS, rate limit and redirects of the deleted one.
        data: { name, authMode, enabled: true, activeVersionId: null, deletedAt: null, invokeOptions: Prisma.DbNull, createdBy: userId ?? null },
      })) as FunctionRow;
    }
    try {
      return (await this.prisma.edgeFunction.create({
        data: { projectId, slug, name, authMode, createdBy: userId ?? null },
      })) as FunctionRow;
    } catch (err: any) {
      if (err?.code === 'P2002') {
        if (conflictIfExists) throw new ConflictException(coded('FUNCTION_NAME_TAKEN', `A function named "${slug}" already exists.`, { name: slug }));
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
    body: { name?: unknown; authMode?: unknown; enabled?: unknown; cors?: unknown; rateLimit?: unknown; redirectSchemes?: unknown },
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
    // Stage 15: CORS, the per-address rate limit and the app-link schemes of redirects. Absent keeps the stored
    // value, null removes it.
    if (body?.cors !== undefined || body?.rateLimit !== undefined || body?.redirectSchemes !== undefined) {
      const current = invokeOptionsOf(fn.invokeOptions);
      const next = {
        cors: body.cors !== undefined ? parseCorsOptions(body.cors) : current.cors,
        rateLimit: body.rateLimit !== undefined ? parseRateLimitOptions(body.rateLimit) : current.rateLimit,
        redirectSchemes: body.redirectSchemes !== undefined ? parseRedirectSchemes(body.redirectSchemes) : current.redirectSchemes,
      };
      const mode = (data.authMode as string | undefined) ?? fn.authMode;
      if (next.rateLimit && body.rateLimit !== undefined && mode !== 'public') {
        throw new BadRequestException(coded('FUNCTION_RATE_LIMIT_PUBLIC_ONLY', 'rateLimit applies to public functions only (authMode "public"): a key already identifies the caller.'));
      }
      data.invokeOptions =
        next.cors || next.rateLimit || next.redirectSchemes
          ? { ...(next.cors ? { cors: next.cors } : {}), ...(next.rateLimit ? { rateLimit: next.rateLimit } : {}), ...(next.redirectSchemes ? { redirectSchemes: next.redirectSchemes } : {}) }
          : Prisma.DbNull;
    }
    const updated = (await this.prisma.edgeFunction.update({ where: { id: fn.id }, data })) as FunctionRow;
    return this.view(updated);
  }

  /**
   * Delete: the function stops answering at once (soft delete keeps the slug restorable) and its versions
   * and artefacts are purged (R11.2). A version whose artefact could not be removed stays, keeps counting
   * toward the project's artefact quota, and is retried by the next deploy of the project.
   */
  async remove(
    projectId: string,
    rawSlug: string,
    userId: string | undefined,
    via: 'session' | 'token' = 'session',
  ): Promise<{ deleted: true; versionsRemoved: number }> {
    await this.open(projectId, userId, true);
    const fn = await this.findLive(projectId, validateSlug(rawSlug));
    await this.prisma.edgeFunction.update({
      where: { id: fn.id },
      data: { deletedAt: new Date(), enabled: false, activeVersionId: null },
    });
    // A deleted function has no schedules: nothing may fire it again, and a new function with the slug starts empty.
    await this.prisma.edgeFunctionSchedule.deleteMany({ where: { projectId, functionId: fn.id } });
    // Its triggers go with it, the table triggers (bf_hooks.capture) too: none may keep running on every write (#597).
    await this.triggers?.removeForFunction(projectId, fn.id);
    const versionsRemoved = await this.purgeVersions(projectId, fn.id);
    await auditFunctions(this.prisma, this.logger, {
      userId,
      via,
      action: 'functions.delete',
      projectId,
      metadata: { slug: fn.slug, functionId: fn.id, versionsRemoved },
    });
    return { deleted: true, versionsRemoved };
  }

  /** Remove every version of a function, artefacts first. Returns how many were removed. */
  private async purgeVersions(projectId: string, functionId: string): Promise<number> {
    const rows = (await this.prisma.edgeFunctionVersion.findMany({
      where: { functionId, projectId },
      select: { id: true, sourceKey: true, bundleKey: true },
    })) as Array<{ id: string; sourceKey: string; bundleKey: string | null }>;
    let removed = 0;
    for (const r of rows) {
      try {
        await this.storage.removePlatformObject(FUNCTIONS_BUCKET, r.sourceKey);
        if (r.bundleKey) await this.storage.removePlatformObject(FUNCTIONS_BUCKET, r.bundleKey);
        await this.prisma.edgeFunctionVersion.delete({ where: { id: r.id } });
        removed++;
      } catch (err: any) {
        this.logger.warn(`Version ${r.id} of a deleted function not purged yet: ${err?.message ?? err}`);
      }
    }
    return removed;
  }

  /** Versions left behind by deleted functions (a failed purge) are retried before a deploy counts bytes. */
  private async purgeDeletedLeftovers(projectId: string): Promise<void> {
    const deleted = (await this.prisma.edgeFunction.findMany({
      where: { projectId, deletedAt: { not: null } },
      select: { id: true },
    })) as Array<{ id: string }>;
    for (const d of deleted) {
      if ((await this.prisma.edgeFunctionVersion.count({ where: { functionId: d.id, projectId } })) > 0) {
        await this.purgeVersions(projectId, d.id);
      }
    }
  }

  /** Bytes of every stored artefact of the project, deleted functions' leftovers included. */
  async artefactBytes(projectId: string): Promise<number> {
    const rows = (await this.prisma.edgeFunctionVersion.findMany({
      where: { projectId },
      select: { sourceSize: true, bundleSize: true },
    })) as Array<{ sourceSize: number; bundleSize: number | null }>;
    return rows.reduce((sum, r) => sum + (r.sourceSize ?? 0) + (r.bundleSize ?? 0), 0);
  }

  private async assertArtefactQuota(projectId: string, incoming: number): Promise<void> {
    await this.purgeDeletedLeftovers(projectId);
    const used = await this.artefactBytes(projectId);
    if (used + incoming > MAX_PROJECT_ARTEFACT_BYTES) {
      throw new HttpException(
        {
          statusCode: 413,
          code: ARTEFACT_QUOTA_CODE,
          message: `The project's functions already store ${used} bytes of code; the limit is ${MAX_PROJECT_ARTEFACT_BYTES}. Delete unused functions or versions first.`, details: { used, max: MAX_PROJECT_ARTEFACT_BYTES },
        },
        413,
      );
    }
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
    via: 'session' | 'token' = 'session',
  ): Promise<EdgeFunctionView> {
    await this.open(projectId, userId, true);
    const fn = await this.findLive(projectId, validateSlug(rawSlug));
    const number = Number(rawNumber);
    if (!Number.isInteger(number) || number < 1) throw new BadRequestException('The version must be a positive whole number.');
    const version = (await this.prisma.edgeFunctionVersion.findFirst({
      where: { functionId: fn.id, projectId, number },
    })) as VersionRow | null;
    if (!version) throw new NotFoundException(coded('FUNCTION_VERSION_NOT_FOUND', 'Version not found'));
    if (version.status !== VERSION_STATUS.READY) {
      throw new ConflictException(coded('FUNCTION_VERSION_NOT_READY', `Version ${number} is ${version.status}; only a READY version can be activated.`, { version: number, status: version.status }));
    }
    const updated = (await this.prisma.edgeFunction.update({
      where: { id: fn.id },
      data: { activeVersionId: version.id },
    })) as FunctionRow;
    await auditFunctions(this.prisma, this.logger, {
      userId,
      via,
      action: 'functions.activate',
      projectId,
      metadata: { slug: fn.slug, functionId: fn.id, version: number, previousVersionId: fn.activeVersionId },
    });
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
    via: 'session' | 'token' = 'session',
  ): Promise<{ function: EdgeFunctionView; version: EdgeFunctionVersionView }> {
    await this.open(projectId, userId, true);
    const slug = validateSlug(rawSlug);

    let validated;
    try {
      validated = await validateFunctionArchive(archive);
    } catch (err) {
      if (err instanceof ArchiveError) {
        throw new HttpException({ statusCode: err.status, code: err.code, message: err.message }, err.status);
      }
      throw err;
    }

    await this.assertArtefactQuota(projectId, validated.stored.size);

    const wasLive = await this.prisma.edgeFunction.findFirst({ where: { projectId, slug, deletedAt: null }, select: { id: true } });
    const fn = await this.createRow(projectId, slug, { name: options.name, authMode: options.authMode }, userId, false);
    // A first deploy whose upload cannot be stored must not leave an empty function behind (R4b).
    const undoNewFunction = async () => {
      if (wasLive) return;
      await this.prisma.edgeFunction
        .update({ where: { id: fn.id }, data: { deletedAt: new Date(), enabled: false, activeVersionId: null } })
        .catch(() => undefined);
    };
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
      await undoNewFunction();
      throw new ServiceUnavailableException(coded('FUNCTION_UPLOAD_FAILED', 'The upload could not be stored. Nothing was deployed; try again.'));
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
      await undoNewFunction();
      throw new ConflictException(coded('FUNCTION_DEPLOY_RUNNING', 'Another deploy of this function is in progress; try again.'));
    }

    // The team and account bound the build's slots at the router; without them the build does not start (fail closed).
    const owner = (await this.prisma.project
      .findUnique({
        where: { id: projectId },
        select: { teamId: true, team: { select: { members: { where: { role: 'OWNER' }, orderBy: { createdAt: 'asc' }, take: 1, select: { userId: true } } } } },
      })
      .catch(() => null)) as { teamId?: string; team?: { members?: Array<{ userId: string }> } } | null;
    const result = !owner?.teamId
      ? { status: 'FAILED' as const, log: 'The build could not be started; deploy again in a minute.' }
      : await this.runtime
      .build({
        projectId,
        ownerId: owner.teamId,
        accountId: owner.team?.members?.[0]?.userId,
        functionId: fn.id,
        slug,
        versionId: version.id,
        versionNumber: version.number,
        sourceSha256: validated.stored.sha256,
        entrypoint: validated.entrypoint,
        source: validated.stored.bytes,
      })
      .catch((err: any) => ({ status: 'FAILED' as const, log: `The build could not be started: ${err?.message ?? err}` }));

    const built = await this.storeBundle(projectId, fn.id, version.id, result);
    version = (await this.prisma.edgeFunctionVersion.update({
      where: { id: version.id },
      data: {
        status: built.ready ? VERSION_STATUS.READY : VERSION_STATUS.FAILED,
        buildLog: String(built.log ?? '').slice(0, 64 * 1024),
        bundleKey: built.ready ? built.bundleKey : null,
        bundleSha256: built.ready ? built.bundleSha256 : null,
        bundleSize: built.ready ? built.bundleSize : null,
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
    await auditFunctions(this.prisma, this.logger, {
      userId,
      via,
      action: 'functions.deploy',
      projectId,
      success: version.status === VERSION_STATUS.READY,
      metadata: {
        slug,
        functionId: fn.id,
        version: version.number,
        status: version.status,
        activated: current.activeVersionId === version.id,
        sourceSha256: version.sourceSha256,
        sourceSize: version.sourceSize,
      },
    });
    return { function: await this.view(current), version: this.versionView(version, current.activeVersionId) };
  }

  /** Store the bundle a build returned; a missing, oversized or unstorable bundle fails the version. */
  private async storeBundle(
    projectId: string,
    functionId: string,
    versionId: string,
    result: { status: string; log: string; bundle?: Buffer; bundleKey?: string; bundleSha256?: string },
  ): Promise<{ ready: boolean; log: string; bundleKey: string | null; bundleSha256: string | null; bundleSize: number | null }> {
    const log = String(result.log ?? '');
    if (result.status !== 'READY') return { ready: false, log, bundleKey: null, bundleSha256: null, bundleSize: null };
    if (!result.bundle) {
      // A driver that stored the bundle itself (tests) reports its key.
      return { ready: true, log, bundleKey: result.bundleKey ?? null, bundleSha256: result.bundleSha256 ?? null, bundleSize: null };
    }
    if (result.bundle.length > MAX_BUNDLE_BYTES) {
      return { ready: false, log: `${log}\nThe built bundle is ${result.bundle.length} bytes; the limit is ${MAX_BUNDLE_BYTES}.`, bundleKey: null, bundleSha256: null, bundleSize: null };
    }
    // The artefact is the bundle alone, or (with static files) a gzip archive of the bundle and the files
    // (apps/fn-runtime/artefact.ts). Stored and pushed as opaque bytes either way; its sha256 covers all of it.
    const archive = isArtefactArchive(result.bundle);
    const bundleKey = `${projectId}/${functionId}/${versionId}${archive ? '.tar.gz' : '.js'}`;
    try {
      await this.storage.putPlatformObjectStream(FUNCTIONS_BUCKET, bundleKey, Readable.from(result.bundle), archive ? 'application/gzip' : 'text/javascript');
    } catch (err: any) {
      this.logger.error(`Function bundle upload failed for project ${projectId}: ${err?.message ?? err}`);
      return { ready: false, log: `${log}\nThe built bundle could not be stored; deploy again.`, bundleKey: null, bundleSha256: null, bundleSize: null };
    }
    return {
      ready: true,
      log,
      bundleKey,
      bundleSha256: createHash('sha256').update(result.bundle).digest('hex'),
      bundleSize: result.bundle.length,
    };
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

/** True for the archive form of a built artefact (gzip magic bytes); JavaScript text never starts with them. */
export function isArtefactArchive(bytes: Buffer): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

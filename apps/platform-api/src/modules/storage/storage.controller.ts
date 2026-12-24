import {
  Controller,
  Get,
  Post,
  Delete,
  Patch,
  Param,
  Query,
  Body,
  Req,
  Res,
  Headers,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  ParseFilePipe,
  MaxFileSizeValidator,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  NotImplementedException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Request, Response } from 'express';
import { createReadStream } from 'fs';
import { StorageService } from './storage.service';
import { ImageTransformService } from './image-transform.service';
import { StorageAccessService, StoragePolicyMode, decide } from './storage-access.service';
import { isPrivileged, ownerMeta, ownerOf, storageCaller } from './storage-caller';
import {
  ContentLengthGuard,
  Semaphore,
  readSpooledHead,
  removeSpooled,
  resolveMaxConcurrentUploads,
  resolveMaxUploadBytes,
  spoolMulterOptions,
} from './upload-spool';
import { JwtOrApiKeyGuard } from '../../common/guards/jwt-or-apikey.guard';
import {
  AnonKeyAllowed,
  AuthenticatedKeyOnly,
  ServiceKeyOnly,
} from '../../common/decorators/api-key-scope.decorator';
import {
  CurrentUser,
  JwtPayload,
} from '../../common/decorators/current-user.decorator';
import { BucketLimitInputError, BucketLimitsPatch, contentViolation, formatBytes, hasLimits, parseBucketBody } from './bucket-limits';
import { BucketLimitsService, violationException } from './bucket-limits.service';
import { OBJECT_PATH_RULE, objectPathRule, assertObjectPath, assertWritableObjectPath, isSafeObjectPath, isWritableObjectPath } from './object-path';
import {
  ProjectActivityKind,
  ProjectActivityService,
} from '../projects/project-activity.service';
import { sendStream } from '../../common/utils/send-stream';
import { coded } from '../../common/errors/coded';

/**
 * Default ceiling for a single-request upload; STORAGE_MAX_UPLOAD_MB overrides
 * it at boot. The body is spooled to disk and streamed to the store, so the
 * figure is bounded by scratch disk rather than by the API's heap.
 */
export const MAX_FILE_SIZE = 500 * 1024 * 1024; // 500 MB
const maxUploadBytes = resolveMaxUploadBytes(MAX_FILE_SIZE);
/** Uploads streaming to the store at once on this instance; beyond it the route answers 503. */
const uploadSlots = new Semaphore(resolveMaxConcurrentUploads());

/**
 * Cache-Control for a publicly readable object. Short by default because a
 * file can be replaced at the same path; STORAGE_PUBLIC_CACHE_SECONDS
 * overrides it (0 keeps the response revalidating on every read).
 */
function publicCacheControl(): string {
  const raw = Number.parseInt(process.env.STORAGE_PUBLIC_CACHE_SECONDS ?? '300', 10);
  const seconds = Number.isFinite(raw) && raw >= 0 ? Math.min(raw, 31_536_000) : 300;
  return seconds === 0
    ? 'public, max-age=0, must-revalidate'
    : `public, max-age=${seconds}, stale-while-revalidate=60`;
}

const SORT_KEYS = ['name', 'size', 'lastModified'] as const;

/** Optional paging and ordering of a listing; with no parameter it is returned as the store gives it. */
export function pageObjects<T extends { name: string; prefix?: string; size?: number; lastModified?: Date | string }>(
  objects: T[],
  q: { limit?: string; offset?: string; sortBy?: string; order?: string },
): T[] {
  const whole = (v: string | undefined, what: string, min: number, max = Number.MAX_SAFE_INTEGER) => {
    if (v === undefined) return undefined;
    const n = /^\d+$/.test(v) ? Number(v) : NaN;
    if (!(n >= min && n <= max)) {
      throw new BadRequestException(`${what} must be a whole number from ${min}${max < Number.MAX_SAFE_INTEGER ? ` to ${max}` : ' up'}`);
    }
    return n;
  };
  const limit = whole(q.limit, 'limit', 1, 1000);
  const offset = whole(q.offset, 'offset', 0) ?? 0;
  if (q.sortBy !== undefined && !(SORT_KEYS as readonly string[]).includes(q.sortBy)) {
    throw new BadRequestException(`sortBy must be one of: ${SORT_KEYS.join(', ')}`);
  }
  if (q.order !== undefined && q.order !== 'asc' && q.order !== 'desc') {
    throw new BadRequestException('order must be asc or desc');
  }
  let out = objects;
  if (q.sortBy) {
    const key = (o: T): string | number =>
      q.sortBy === 'size'
        ? o.size ?? 0
        : q.sortBy === 'lastModified'
          ? new Date(o.lastModified ?? 0).getTime()
          : o.name || o.prefix || '';
    const dir = q.order === 'desc' ? -1 : 1;
    out = [...objects].sort((a, b) => (key(a) < key(b) ? -dir : key(a) > key(b) ? dir : 0));
  }
  return limit === undefined && !offset ? out : out.slice(offset, limit === undefined ? undefined : offset + limit);
}

/** A folder entry carries `prefix` only, as documented; an empty `name` read as a file with no name (#168). */
export function withoutFolderName<T extends { name?: string; prefix?: string }>(o: T): T | Omit<T, 'name'> {
  if (!o.prefix || o.name) return o;
  const rest: Partial<T> = { ...o };
  delete rest.name;
  return rest as Omit<T, 'name'>;
}

/**
 * What a request may say when it creates a bucket. Checked here, at the HTTP
 * edge, and not in StorageService: the importers call the service with names
 * and flags copied from another project, and refusing those there would drop
 * buckets without a word.
 *
 * The store folds a bucket name to lowercase, so accepting "My-Bucket" answered
 * with that name, listed "my-bucket", and made the lowercase spelling a 409.
 */
export function assertBucketBody(body: { name?: unknown; public?: unknown } | undefined): void {
  if (body !== undefined && body !== null && (typeof body !== 'object' || Array.isArray(body))) {
    throw new BadRequestException('The request body must be a JSON object');
  }
  const name = body?.name;
  if (typeof name === 'string' && /[A-Z]/.test(name)) {
    throw new BadRequestException(coded('STORAGE_BUCKET_NAME_INVALID', 'Bucket name must use lowercase letters; digits, hyphens, underscores, dots and spaces are allowed too'));
  }
  if (body?.public !== undefined && typeof body.public !== 'boolean') {
    throw new BadRequestException('"public" must be true or false');
  }
}

/**
 * The limit fields of a bucket create/update body, with unknown fields refused
 * (they used to be swallowed with a 200). `allowed` names the route's own fields.
 */
export function bucketBodyLimits(body: unknown, allowed: readonly string[]): BucketLimitsPatch {
  try {
    return parseBucketBody(body, allowed).limits;
  } catch (err) {
    if (err instanceof BucketLimitInputError) throw new BadRequestException(err.message);
    throw err;
  }
}

/** One line for the activity log: "max 5 MB, image/*" or "no limits". */
export function describeLimits(l: { fileSizeLimit: number | null; allowedMimeTypes: string[] | null }): string {
  const parts: string[] = [];
  if (l.fileSizeLimit !== null) parts.push(`max ${formatBytes(l.fileSizeLimit)}`);
  if (l.allowedMimeTypes?.length) parts.push(l.allowedMimeTypes.join(', '));
  return parts.length ? parts.join('; ') : 'no limits';
}

export { isSafeObjectPath } from './object-path';

/** A non-empty list of non-empty strings. */
const isPathList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every((p) => typeof p === 'string' && p.trim() !== '');

/**
 * Buckets and objects.
 *
 * The controller defaults to the service key, so a route added here later is
 * closed until someone states otherwise. Carved out of that default: object
 * reads and writes need a signed-in end user, and the two routes a browser
 * reaches with no headers at all — a public file's URL and the download behind
 * it — stay public, because an <img src> cannot send an apikey header.
 *
 * By default a private bucket is still readable by anyone holding the public
 * key through the download route. A project closes that per bucket or prefix
 * with an access rule (StoragePolicy, administered by StoragePolicyController)
 * which this controller enforces on download, render, list, delete and
 * overwrite. With no rule, nothing here changes.
 *
 * A project with storageAuthz 'rls' is authorised by its own storage.objects
 * policies, which only storage/v1 evaluates: here an anon or end-user caller is
 * refused (public buckets stay readable through download and render), and the
 * service key and dashboard members work as before.
 */
@Controller('projects/:projectId/storage')
@UseGuards(JwtOrApiKeyGuard)
@ServiceKeyOnly()
export class StorageController {
  constructor(
    private readonly storage: StorageService,
    private readonly activity: ProjectActivityService,
    private readonly transforms: ImageTransformService,
    private readonly access: StorageAccessService,
    private readonly limits: BucketLimitsService,
  ) {}

  /**
   * `statObject` for access checks, resolving the physical bucket once per request. The lookup's
   * promise is kept, not its result: callers run in parallel (objects/exists takes 1000 paths), and
   * keeping the result only after the first await started one lookup per path.
   */
  private statFn(projectId: string, userId: string | undefined, bucketName: string) {
    let physical: Promise<string> | undefined;
    return async (key: string) => {
      physical ??= this.storage.resolveBucket(projectId, userId, bucketName).then((b) => b.minioBucket);
      return this.storage.statObjectIn(await physical, key);
    };
  }

  /** Whether the bucket is private, asked lazily for keys no access rule covers (#320). */
  private privacyFn(projectId: string, userId: string | undefined, bucketName: string) {
    return async () => {
      const { minioBucket } = await this.storage.resolveBucket(projectId, userId, bucketName);
      return !(await this.storage.bucketIsPublic(minioBucket));
    };
  }

  // ── Buckets ────────────────────────────────────────────

  /**
   * The service key and dashboard members get every bucket with its counts and sizes. A signed-in end user gets the
   * public buckets only, without counts or sizes (#546): private bucket names, sizes and file counts are the project's
   * business, and an end user (anonymous sign-in included) must not enumerate them.
   */
  @Get('buckets')
  @AuthenticatedKeyOnly()
  async listBuckets(
    @Param('projectId') projectId: string,
    @CurrentUser() user?: JwtPayload,
    @Req() req?: Request,
  ) {
    const caller = storageCaller(req);
    await this.access.assertPresetAuthz(caller, projectId);
    if (!isPrivileged(caller)) return this.storage.listPublicBuckets(projectId);
    return this.storage.listBuckets(projectId, user?.sub);
  }

  @Post('buckets')
  async createBucket(
    @Param('projectId') projectId: string,
    @Body() body: { name: string; public?: boolean; accessRule?: string; fileSizeLimit?: number | string | null; allowedMimeTypes?: string[] | null },
    @CurrentUser() user?: JwtPayload,
  ) {
    assertBucketBody(body);
    // Parsed before the bucket exists, so a bad limit or rule creates nothing.
    const patch = bucketBodyLimits(body, ['name', 'public', 'accessRule']);
    this.access.initialMode(body?.public === true, body?.accessRule);
    const result = await this.storage.createBucket(projectId, user?.sub, body.name, body.public);
    const limits = await this.limits.set(projectId, body.name, patch, user?.sub);
    // #320: a new private bucket starts owner-only unless the request asks otherwise.
    const accessRule = await this.access.applyInitialRule(
      projectId,
      body.name,
      body.public === true,
      body.accessRule,
      user?.sub,
    );
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.STORAGE_BUCKET_CREATED,
      title: `Storage bucket created: ${body.name}`,
      detail: `${body.public ? 'Public bucket' : 'Private bucket'}${accessRule ? `; access rule ${accessRule}` : ''}${hasLimits(limits) ? `; ${describeLimits(limits)}` : ''}`,
    });
    return { ...result, ...limits, accessRule: accessRule ?? 'default' };
  }

  @Delete('buckets/:bucketName')
  async deleteBucket(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Query('force') force?: string,
    @CurrentUser() user?: JwtPayload,
  ) {
    const result = await this.storage.deleteBucket(projectId, user?.sub, bucketName, {
      force: force === 'true' || force === '1',
    });
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.STORAGE_BUCKET_DELETED,
      title: `Storage bucket deleted: ${bucketName}`,
    });
    return result;
  }

  @Patch('buckets/:bucketName')
  async updateBucket(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Body() body: { public?: boolean; fileSizeLimit?: number | string | null; allowedMimeTypes?: string[] | null },
    @CurrentUser() user?: JwtPayload,
  ) {
    // {"public":"yes"} used to be truthy and made the bucket public; {} and
    // unknown fields were answered 200 without changing anything.
    const patch = bucketBodyLimits(body, ['public']);
    if (body?.public !== undefined && typeof body.public !== 'boolean') {
      throw new BadRequestException('"public" must be true or false');
    }
    const limitsChanged = patch.fileSizeLimit !== undefined || patch.allowedMimeTypes !== undefined;
    if (body?.public === undefined && !limitsChanged) {
      throw new BadRequestException('Send at least one of: public, fileSizeLimit, allowedMimeTypes');
    }
    // Ownership first: a bucket this project does not own answers 404 before anything is written.
    await this.storage.resolveBucket(projectId, user?.sub, bucketName);
    const result: { public?: boolean; fileSizeLimit?: number | null; allowedMimeTypes?: string[] | null } = {};
    if (typeof body?.public === 'boolean') {
      Object.assign(result, await this.storage.toggleBucketPublic(projectId, user?.sub, bucketName, body.public));
      await this.activity.append(projectId, {
        userId: user?.sub,
        kind: ProjectActivityKind.STORAGE_BUCKET_UPDATED,
        title: `Storage bucket visibility updated: ${bucketName}`,
        detail: body.public ? 'Set public' : 'Set private',
      });
    }
    const limits = await this.limits.set(projectId, bucketName, patch, user?.sub);
    if (limitsChanged) {
      await this.activity.append(projectId, {
        userId: user?.sub,
        kind: ProjectActivityKind.STORAGE_BUCKET_UPDATED,
        title: `Storage bucket limits updated: ${bucketName}`,
        detail: describeLimits(limits),
      });
    }
    return { ...result, ...limits };
  }

  @Get('buckets/:bucketName/public-url')
  @AnonKeyAllowed()
  async getPublicUrl(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Query('path') path: string,
    @CurrentUser() user?: JwtPayload,
    @Req() req?: Request,
  ) {
    const result = await this.storage.getPublicUrl(projectId, user?.sub, bucketName, path || '');
    // An end user (anon or signed in) gets the answer a missing bucket gives, so private bucket
    // names cannot be probed here (security tick 2026-12-19, L3).
    if (!result.public && !isPrivileged(storageCaller(req))) throw new NotFoundException(coded('STORAGE_BUCKET_NOT_FOUND', `Bucket "${bucketName}" not found`, { bucket: bucketName }));
    return result;
  }

  // ── Folders & Objects ──────────────────────────────────

  @Post('buckets/:bucketName/folders')
  @AuthenticatedKeyOnly()
  async createFolder(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Body() body: { path: string },
    @CurrentUser() user?: JwtPayload,
    @Req() req?: Request,
  ) {
    await this.access.assertPresetAuthz(storageCaller(req), projectId);
    const result = await this.storage.createFolder(projectId, user?.sub, bucketName, body.path);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.STORAGE_OBJECT_UPLOADED,
      title: `Storage folder created: ${bucketName}`,
      detail: result.name,
    });
    return result;
  }

  @Post('buckets/:bucketName/objects/exists')
  @AuthenticatedKeyOnly()
  async findExisting(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Body() body: { paths: string[] },
    @CurrentUser() user?: JwtPayload,
    @Req() req?: Request,
  ) {
    const caller = storageCaller(req);
    await this.access.assertPresetAuthz(caller, projectId);
    const existing = await this.storage.findExistingObjects(
      projectId,
      user?.sub,
      bucketName,
      body.paths || [],
    );
    if (isPrivileged(caller)) return { existing };
    // The read rule applies here too: under owner-only an end user learns only about their own
    // files, not which paths other users hold (security tick 2026-12-19, L4).
    const stat = this.statFn(projectId, user?.sub, bucketName);
    const readable = await Promise.all(
      existing.map(async (key) => {
        const mode = await this.access.resolveMode(projectId, bucketName, key);
        if (!mode || mode === 'public-read') return true;
        return decide(caller, mode, mode === 'owner-only' ? ownerOf(await stat(key)) : undefined) === 'allow';
      }),
    );
    return { existing: existing.filter((_, i) => readable[i]) };
  }

  @Post('buckets/:bucketName/objects/move')
  @AuthenticatedKeyOnly()
  async moveObjects(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Body() body: { sources: string[]; destFolder: string },
    @Req() req: Request,
    @CurrentUser() user?: JwtPayload,
  ) {
    if (!isPathList(body?.sources) || (body.destFolder !== undefined && typeof body.destFolder !== 'string')) {
      throw new BadRequestException('Send {"sources": [paths], "destFolder": "folder/"}; sources is a non-empty list of paths');
    }
    for (const source of body.sources) assertObjectPath(source, 'source path');
    if (body.destFolder) assertWritableObjectPath(body.destFolder, 'destination folder');
    await this.access.assertPresetAuthz(storageCaller(req), projectId);
    await this.access.assertCanModifyAll(
      storageCaller(req),
      projectId,
      bucketName,
      body.sources,
      this.statFn(projectId, user?.sub, bucketName),
      'move',
      this.privacyFn(projectId, user?.sub, bucketName),
    );
    const result = await this.storage.moveObjects(
      projectId,
      user?.sub,
      bucketName,
      body.sources,
      body.destFolder || '',
    );
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.STORAGE_OBJECT_UPLOADED,
      title: `Storage items moved: ${bucketName}`,
      detail: `${result.moved} item(s) → ${body.destFolder || '/'}`,
    });
    return result;
  }

  /** Copy one object to a new key in the same bucket; an existing destination is never overwritten. */
  @Post('buckets/:bucketName/objects/copy')
  @AuthenticatedKeyOnly()
  async copyObject(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Body() body: { source: string; destination: string },
    @Req() req: Request,
    @CurrentUser() user?: JwtPayload,
  ) {
    const { source, destination } = await this.checkSourceAndDestination(projectId, bucketName, body, req, user, 'read');
    const result = await this.storage.copyObject(
      projectId,
      user?.sub,
      bucketName,
      source,
      destination,
      bucketName,
      ownerMeta(storageCaller(req)),
    );
    return { name: result.name, size: result.size };
  }

  /** Rename one object to a new key in the same bucket (the destination is the whole key, not a folder). */
  @Post('buckets/:bucketName/objects/rename')
  @AuthenticatedKeyOnly()
  async renameObject(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Body() body: { source: string; destination: string },
    @Req() req: Request,
    @CurrentUser() user?: JwtPayload,
  ) {
    const { source, destination } = await this.checkSourceAndDestination(projectId, bucketName, body, req, user, 'move');
    const result = await this.storage.moveObject(projectId, user?.sub, bucketName, source, destination);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.STORAGE_OBJECT_UPLOADED,
      title: `Storage item renamed: ${bucketName}`,
      detail: `${source} → ${destination}`,
    });
    return { name: result.name };
  }

  /** Shared checks of copy and rename: valid keys, the source exists and the caller may use it, the destination is free. */
  private async checkSourceAndDestination(
    projectId: string,
    bucketName: string,
    body: { source: string; destination: string },
    req: Request,
    user: JwtPayload | undefined,
    verb: 'read' | 'move',
  ) {
    if (!isPathList([body?.source, body?.destination]) || body.source.endsWith('/') || body.destination.endsWith('/')) {
      throw new BadRequestException('Send {"source": "a/b.txt", "destination": "c/d.txt"}: two object keys, not folders');
    }
    assertObjectPath(body.source, 'source path');
    assertWritableObjectPath(body.destination, 'destination path');
    const source = body.source.replace(/^\/+/, '');
    const destination = body.destination.replace(/^\/+/, '');
    const caller = storageCaller(req);
    await this.access.assertPresetAuthz(caller, projectId);
    const stat = this.statFn(projectId, user?.sub, bucketName);
    const existing = await stat(source);
    if (!existing) throw new NotFoundException(coded('STORAGE_OBJECT_NOT_FOUND', `Object "${source}" not found`, { object: source }));
    if (verb === 'read') {
      const mode = await this.access.resolveMode(projectId, bucketName, source);
      this.access.assertCanRead(caller, mode, existing, source);
      if (!mode && !isPrivileged(caller) && (await this.privacyFn(projectId, user?.sub, bucketName)())) {
        this.access.assertRuleless(caller, 'read', existing, source);
      }
    } else {
      await this.access.assertCanModifyAll(
        caller, projectId, bucketName, [source], stat, 'move', this.privacyFn(projectId, user?.sub, bucketName),
      );
    }
    if (source !== destination && (await stat(destination))) {
      throw new ConflictException(coded('STORAGE_OBJECT_EXISTS', `An object already exists at "${destination}"`, { path: destination }));
    }
    return { source, destination };
  }

  @Get('buckets/:bucketName/objects')
  @AuthenticatedKeyOnly()
  async listObjects(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Query('prefix') prefix: string,
    @Req() req: Request,
    @CurrentUser() user?: JwtPayload,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('sortBy') sortBy?: string,
    @Query('order') order?: string,
  ) {
    const caller = storageCaller(req);
    await this.access.assertPresetAuthz(caller, projectId);
    // Project access and bucket ownership, as listObjects checked them; then the listing rule
    // storage/v1 uses, so an owner-only bucket hides other users' folders here too (#8).
    const { minioBucket } = await this.storage.resolveBucket(projectId, user?.sub, bucketName);
    const visible = await this.access.listVisible(caller, projectId, bucketName, prefix || '', {
      list: (p, recursive) => this.storage.listObjectsIn(minioBucket, p, recursive),
      stat: (k) => this.storage.statObjectIn(minioBucket, k),
    });
    return pageObjects(visible, { limit, offset, sortBy, order }).map(withoutFolderName);
  }

  // The body lands in a disk spool (multer stops reading at the limit, which
  // Nest reports as 413) and is streamed to the store from there, so a large
  // upload costs scratch disk for a few seconds instead of heap. The guard
  // refuses a hopeless Content-Length before any byte is written.
  @Post('buckets/:bucketName/objects')
  @AuthenticatedKeyOnly()
  @UseGuards(new ContentLengthGuard(maxUploadBytes))
  @UseInterceptors(FileInterceptor('file', spoolMulterOptions(maxUploadBytes)))
  async uploadObject(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Query('path') filePath: string,
    @UploadedFile(
      new ParseFilePipe({
        validators: [new MaxFileSizeValidator({ maxSize: maxUploadBytes })],
        fileIsRequired: true,
      }),
    )
    file: Express.Multer.File,
    @Req() req: Request,
    @CurrentUser() user?: JwtPayload,
  ) {
    const objectPath = filePath || file.originalname;
    if (!isWritableObjectPath(objectPath)) {
      await removeSpooled(file.path);
      throw new BadRequestException(`Invalid object path. ${objectPathRule()}.`);
    }
    const caller = storageCaller(req);
    try {
      await this.access.assertPresetAuthz(caller, projectId);
    } catch (err) {
      await removeSpooled(file.path);
      throw err;
    }

    const release = uploadSlots.tryAcquire();
    if (!release) {
      await removeSpooled(file.path);
      throw new ServiceUnavailableException(coded('STORAGE_UPLOADS_BUSY', 'Too many uploads in progress, retry shortly'));
    }
    try {
      // The bucket's own limits, on the length multer counted and the declared type.
      const limits = await this.limits.assertUpload(projectId, bucketName, { size: file.size, contentType: file.mimetype });
      // And the file's own first bytes, as storage/v1 checks them: the header alone does not pass an allowed-type list (#8).
      if (limits?.allowedMimeTypes) {
        const mismatch = contentViolation(bucketName, limits, await readSpooledHead(file.path), file.mimetype);
        if (mismatch) throw violationException(mismatch);
      }
      // Writing over someone else's object counts as touching it.
      // Owner-only locations, and private buckets with no rule (#320): the same rule as the
      // resumable upload, in StorageAccessService.assertCanWriteOver.
      const key = objectPath.replace(/^\/+/, '');
      const stat = this.statFn(projectId, user?.sub, bucketName);
      await this.access.assertCanWriteOver(
        caller,
        projectId,
        bucketName,
        key,
        () => stat(key),
        this.privacyFn(projectId, user?.sub, bucketName),
      );

      const uploaded = await this.storage.uploadObjectStream(
        projectId,
        user?.sub,
        bucketName,
        objectPath,
        createReadStream(file.path),
        file.size,
        file.mimetype,
        ownerMeta(caller),
        file.size === 0,
      );
      await this.activity.append(projectId, {
        userId: user?.sub,
        kind: ProjectActivityKind.STORAGE_OBJECT_UPLOADED,
        title: `Storage object uploaded: ${bucketName}`,
        detail: objectPath,
        metadata: { size: file.size, contentType: file.mimetype },
      });
      return uploaded;
    } finally {
      release();
      await removeSpooled(file.path);
    }
  }

  // A browser loads a file through an <img>, <video> or <a download>, none of
  // which can set an apikey header, so this route is the one that stays open to
  // the public key. It is what getPublicUrl() points at.
  @Get('buckets/:bucketName/objects/download')
  @AnonKeyAllowed()
  async downloadObject(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Query('path') objectPath: string,
    @Req() req: Request,
    @CurrentUser() user: JwtPayload | undefined,
    @Res() res: Response,
  ) {
    // Authorise before touching the store: a refused caller must not learn
    // whether the object exists (403 either way), and nothing is opened for it.
    const gate = await this.authorizeRead(req, projectId, user?.sub, bucketName, objectPath);
    const { stream, stat } = await this.storage.getObject(
      projectId,
      user?.sub,
      bucketName,
      objectPath,
    );
    this.assertReadable(req, gate.mode, objectPath, stat, stream, gate.ruleless);

    // A shared cache (CDN, proxy) may keep a copy only when anyone could have
    // fetched it: the bucket is public and no access rule narrows this key.
    // Everything else says `private`, so a CDN placed in front never serves a
    // protected object to somebody else.
    const cacheable = gate.cacheable;
    const etag = stat.etag ? `"${String(stat.etag).replace(/"/g, '')}"` : undefined;
    const cacheHeaders: Record<string, string> = {
      'Cache-Control': cacheable ? publicCacheControl() : 'private, no-cache',
      ...(etag ? { ETag: etag } : {}),
      ...(stat.lastModified ? { 'Last-Modified': new Date(stat.lastModified).toUTCString() } : {}),
    };
    const ifNoneMatch = req.headers?.['if-none-match'];
    if (etag && typeof ifNoneMatch === 'string' && ifNoneMatch.split(',').some((t) => t.trim().replace(/^W\//, '') === etag)) {
      stream.destroy();
      res.status(304).set(cacheHeaders).end();
      return;
    }

    const fileName = objectPath.split('/').pop() || 'download';
    const encodedName = encodeURIComponent(fileName);

    res.set({
      'Content-Type': stat.metaData?.['content-type'] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Content-Disposition': `attachment; filename="${encodedName}"; filename*=UTF-8''${encodedName}`,
      ...cacheHeaders,
    });

    sendStream(res, stream);
  }

  // Resize and re-encode an image on the way out. Reachable like the download
  // route, for the same reason: an <img src> cannot send headers. Only image
  // sources are accepted and the output is bounded by ImageTransformService's
  // limits; a matching If-None-Match answers 304 without touching the pixels.
  @Get('buckets/:bucketName/objects/render')
  @AnonKeyAllowed()
  async renderObject(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Query('path') objectPath: string,
    @Query() query: Record<string, unknown>,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Req() req: Request,
    @CurrentUser() user: JwtPayload | undefined,
    @Res() res: Response,
  ) {
    if (!this.transforms.available()) {
      throw new NotImplementedException('Image transforms are not available on this build');
    }
    const opts = this.transforms.parseTransformQuery(query || {});
    const gate = await this.authorizeRead(req, projectId, user?.sub, bucketName, objectPath);
    const { stream, stat } = await this.storage.getObject(
      projectId,
      user?.sub,
      bucketName,
      objectPath,
    );
    // Before the ETag check: a refused caller must not learn whether its cached copy is current.
    this.assertReadable(req, gate.mode, objectPath, stat, stream, gate.ruleless);

    // `public` only for what anyone may fetch; a private object a service key
    // rendered must never sit in a shared cache for the next anon caller.
    const cacheControl = `${gate.cacheable ? 'public' : 'private'}, max-age=${this.transforms.limits.cacheSeconds}`;
    const etag = this.transforms.etagFor(stat.etag, opts);
    if (ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim() === etag)) {
      stream.destroy();
      res.status(304).set({ ETag: etag, 'Cache-Control': cacheControl }).end();
      return;
    }

    const sourceType = stat.metaData?.['content-type'] || 'application/octet-stream';
    const check = this.transforms.isTransformableSource(sourceType, stat.size);
    if (!check.ok) {
      stream.destroy();
      if (check.reason === 'type') {
        throw new UnsupportedMediaTypeException(
          coded('STORAGE_IMAGE_NOT_TRANSFORMABLE', `"${objectPath}" is not an image that can be transformed (${sourceType})`, { object: objectPath, type: sourceType }),
        );
      }
      const mb = Math.floor(this.transforms.limits.maxSourceBytes / (1024 * 1024));
      throw new PayloadTooLargeException(coded('STORAGE_IMAGE_TOO_LARGE', `Source image exceeds the ${mb} MB transform limit`, { max: mb }));
    }

    const release = this.transforms.tryAcquire();
    if (!release) {
      stream.destroy();
      res.set('Retry-After', '2');
      throw new ServiceUnavailableException(coded('STORAGE_TRANSFORMS_BUSY', 'Too many image transforms in progress, retry shortly'));
    }

    const { stream: out, contentType, format } = this.transforms.transform(stream, sourceType, opts);
    const baseName = (objectPath.split('/').pop() || 'image').replace(/\.[^.]*$/, '');
    const encodedName = encodeURIComponent(`${baseName}.${format === 'jpeg' ? 'jpg' : format}`);

    res.set({
      'Content-Type': contentType,
      'Content-Disposition': `inline; filename="${encodedName}"; filename*=UTF-8''${encodedName}`,
      'Cache-Control': cacheControl,
      ETag: etag,
      'X-Content-Type-Options': 'nosniff',
    });
    res.once('close', () => {
      release();
      out.destroy();
    });
    out.once('error', (err: Error) => {
      release();
      if (res.headersSent) {
        res.destroy();
        return;
      }
      for (const h of ['Content-Disposition', 'Cache-Control', 'ETag']) res.removeHeader(h);
      res
        .status(422)
        .type('application/json')
        .send({ statusCode: 422, message: 'Unprocessable image' });
    });
    out.pipe(res);
  }

  /**
   * First half of the read check, run BEFORE the object is opened.
   *
   *  - A rule matches: a caller the rule refuses outright (anon on
   *    authenticated-read / owner-only) is refused here. The owner check needs
   *    the object's metadata and happens in {@link assertReadable}.
   *  - No rule matches: only the service key and dashboard members may read a
   *    private bucket. Anon and authenticated callers are limited to public
   *    buckets. "No rule" never means "open"; the bucket's own flag decides.
   */
  private async authorizeRead(
    req: Request,
    projectId: string,
    userId: string | undefined,
    bucketName: string,
    objectPath: string,
  ): Promise<{ mode: StoragePolicyMode | null; cacheable: boolean; ruleless?: boolean }> {
    const caller = storageCaller(req);
    if (!isPrivileged(caller) && (await this.access.isRlsProject(projectId))) {
      // The project's storage.objects policies decide here, and only storage/v1 runs
      // them; what stays open is what storage/v1 serves without them: a public bucket.
      let isPublic = false;
      try {
        const { minioBucket } = await this.storage.resolveBucket(projectId, userId, bucketName);
        isPublic = await this.storage.bucketIsPublic(minioBucket);
      } catch {
        isPublic = false;
      }
      if (!isPublic) throw new ForbiddenException(coded('STORAGE_BUCKET_PRIVATE', 'Bucket is private'));
    }
    const mode = await this.access.resolveMode(projectId, bucketName, objectPath);
    if (mode) {
      // Anon is refused by both authenticated-read and owner-only; only an end user's owner tag needs the stat.
      if (mode !== 'public-read' && caller.kind === 'anon') this.access.assertCanRead(caller, mode, null, objectPath);
      return { mode, cacheable: false };
    }
    let isPublic: boolean;
    try {
      const { minioBucket } = await this.storage.resolveBucket(projectId, userId, bucketName);
      isPublic = await this.storage.bucketIsPublic(minioBucket);
    } catch (err) {
      // An unknown bucket stays "not found" for privileged callers; anyone else
      // gets the same refusal as a private bucket, so names leak nothing.
      if (isPrivileged(caller)) throw err;
      throw new ForbiddenException(coded('STORAGE_BUCKET_PRIVATE', 'Bucket is private'));
    }
    if (!isPublic && !isPrivileged(caller)) {
      // A signed-in end user reads a private bucket with no rule, as the signed URL and
      // storage/v1 routes already let them (#320); never cacheable by a CDN.
      if (caller.kind === 'authenticated') return { mode: null, cacheable: false, ruleless: true };
      throw new ForbiddenException(coded('STORAGE_BUCKET_PRIVATE', 'Bucket is private'));
    }
    return { mode: null, cacheable: isPublic };
  }

  /** Second half: the owner-only rule needs the object's metadata. Closes the stream when refusing. */
  private assertReadable(
    req: Request,
    mode: StoragePolicyMode | null,
    objectPath: string,
    stat: { metaData?: Record<string, unknown> },
    stream: { destroy: (err?: Error) => unknown },
    ruleless = false,
  ): void {
    if (!mode && !ruleless) return;
    try {
      if (mode) this.access.assertCanRead(storageCaller(req), mode, stat, objectPath);
      else this.access.assertRuleless(storageCaller(req), 'read', stat, objectPath);
    } catch (err) {
      stream.destroy();
      throw err;
    }
  }

  @Get('buckets/:bucketName/objects/url')
  @AuthenticatedKeyOnly()
  async getPresignedUrl(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Query('path') objectPath: string,
    @Query('expiry') expiryParam: string,
    @Req() req: Request,
    @CurrentUser() user?: JwtPayload,
    @Query('expiresIn') expiresIn?: string,
  ) {
    const MAX_EXPIRY = 7 * 24 * 60 * 60; // 7 days
    const MIN_EXPIRY = 60; // 1 minute
    // `expiresIn` is the spelling the SDKs use; it used to be ignored silently (#320).
    if (expiryParam && expiresIn && expiryParam !== expiresIn) {
      throw new BadRequestException('Send expiry or expiresIn, not both');
    }
    const expiry = expiryParam || expiresIn;
    let expirySeconds = expiry ? parseInt(expiry, 10) : 3600;
    if (isNaN(expirySeconds) || expirySeconds < MIN_EXPIRY || expirySeconds > MAX_EXPIRY) {
      throw new BadRequestException(
        coded('STORAGE_EXPIRY_RANGE', `Expiry must be between ${MIN_EXPIRY} and ${MAX_EXPIRY} seconds`, { min: MIN_EXPIRY, max: MAX_EXPIRY }),
      );
    }
    if (!objectPath) throw new BadRequestException('path is required');
    assertObjectPath(objectPath);
    // A signed URL bypasses every later check, so the rule is applied when it is minted.
    const caller = storageCaller(req);
    await this.access.assertPresetAuthz(caller, projectId);
    const mode = await this.access.resolveMode(projectId, bucketName, objectPath);
    // A URL for a missing object would only fail later, on the first use.
    const stat = await this.statFn(projectId, user?.sub, bucketName)(objectPath);
    if (!stat) throw new NotFoundException(coded('STORAGE_OBJECT_NOT_FOUND', `Object "${objectPath}" not found`, { object: objectPath }));
    if (mode && !isPrivileged(caller)) this.access.assertCanRead(caller, mode, stat, objectPath);

    return this.storage.getPresignedUrl(
      projectId,
      user?.sub,
      bucketName,
      objectPath,
      expirySeconds,
    );
  }

  @Delete('buckets/:bucketName/objects')
  @AuthenticatedKeyOnly()
  async deleteObjects(
    @Param('projectId') projectId: string,
    @Param('bucketName') bucketName: string,
    @Body() body: { paths: string[] },
    @Req() req: Request,
    @CurrentUser() user?: JwtPayload,
  ) {
    const paths = body?.paths;
    if (!Array.isArray(paths) || paths.length === 0 || !paths.every((p) => typeof p === 'string' && isSafeObjectPath(p))) {
      throw new BadRequestException(`Send {"paths": [...]}: a non-empty list of object paths. ${OBJECT_PATH_RULE}.`);
    }
    await this.access.assertPresetAuthz(storageCaller(req), projectId);
    await this.access.assertCanModifyAll(
      storageCaller(req),
      projectId,
      bucketName,
      body.paths || [],
      this.statFn(projectId, user?.sub, bucketName),
      'delete',
      this.privacyFn(projectId, user?.sub, bucketName),
    );
    const result = await this.storage.deleteObjects(projectId, user?.sub, bucketName, body.paths);
    await this.activity.append(projectId, {
      userId: user?.sub,
      kind: ProjectActivityKind.STORAGE_OBJECT_DELETED,
      title: `Storage object(s) deleted: ${bucketName}`,
      detail: `${body.paths.length} path(s)`,
      metadata: { paths: body.paths.slice(0, 20) },
    });
    return result;
  }
}

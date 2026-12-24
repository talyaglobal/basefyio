import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import type { StoragePolicy } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { sameBucketName } from './bucket-names';
import { StorageCaller, isPrivileged, ownerOf } from './storage-caller';
import { WouldDenyCounter, envSwitchOn } from '../../common/utils/enforce-switch';
import { coded } from '../../common/errors/coded';

/**
 * Access rules a project can place on a bucket or on a key prefix inside it.
 *
 *  - `public-read`         any valid key may read (what every bucket does with no rule);
 *                          exists so a prefix inside a stricter bucket can be pinned open.
 *  - `authenticated-read`  reads need a signed-in end user; the public key alone is refused.
 *                          Any signed-in end user may also overwrite and delete any file
 *                          (unless STORAGE_AUTHENTICATED_READ_OWNER_WRITE is on, #606).
 *  - `owner-write`         reads as `authenticated-read`; overwrites, deletes and moves are
 *                          limited to the user who uploaded the object, as under `owner-only` (#606).
 *  - `owner-only`          reads, deletes and overwrites are limited to the user who
 *                          uploaded the object (recorded as x-amz-meta-owner).
 *
 * The service key and dashboard team members are never restricted. A bucket
 * with no rule behaves exactly as it always has.
 */
export const STORAGE_POLICY_MODES = ['public-read', 'authenticated-read', 'owner-write', 'owner-only'] as const;
export type StoragePolicyMode = (typeof STORAGE_POLICY_MODES)[number];

export type AccessDecision = 'allow' | 'deny-anon' | 'deny-owner';
export type AccessVerb = 'read' | 'delete' | 'overwrite' | 'move';

/** Answer of the projects/:id/storage routes to an end user in an 'rls' project. */
export const RLS_MODE_REFUSAL =
  "This project authorises storage with database policies (storageAuthz 'rls'); use the storage/v1 API, which applies them.";

/** How long one instance trusts its copy of a project's rules. */
const CACHE_TTL_MS = 30_000;
/** `statObject` fan-out width when a listing has to be filtered by owner. */
const STAT_BATCH = 25;
/** Most objects looked at per folder when deciding whether a signed-in user may see the folder. */
const FOLDER_SCAN_LIMIT = 500;

export interface ObjectStat {
  metaData?: Record<string, unknown>;
}

/** Pure decision: what this caller may do under this rule to an object with this owner. */
export function decide(
  caller: StorageCaller,
  mode: StoragePolicyMode | null,
  ownerSub?: string,
): AccessDecision {
  if (!mode || mode === 'public-read') return 'allow';
  if (isPrivileged(caller)) return 'allow';
  if (mode === 'authenticated-read' || mode === 'owner-write') {
    return caller.kind === 'authenticated' ? 'allow' : 'deny-anon';
  }
  // owner-only
  if (caller.kind !== 'authenticated') return 'deny-anon';
  return ownerSub !== undefined && ownerSub === caller.sub ? 'allow' : 'deny-owner';
}

/**
 * A private bucket with no access rule (#320). Buckets created before v5.1.2 have no
 * rule; there any signed-in end user could overwrite and delete every file, while the
 * download route refused them even their own upload (the signed URL route and the
 * storage/v1 API let them read). One rule for every route now:
 *  - read: any signed-in end user, as the signed URL and storage/v1 routes already did
 *    (existing apps rely on it); the anon key alone is refused;
 *  - delete, overwrite, move: refused for an object another end user uploaded; the
 *    caller's own files and untagged files (dashboard, service key) work as before.
 * `owner-only` (the default for new private buckets) is the rule for private files.
 * The service key and dashboard members are never restricted.
 */
export function decideRuleless(caller: StorageCaller, verb: AccessVerb, ownerSub?: string): AccessDecision {
  if (isPrivileged(caller)) return 'allow';
  if (caller.kind !== 'authenticated') return verb === 'read' ? 'deny-anon' : 'allow';
  if (verb === 'read') return 'allow';
  return ownerSub !== undefined && ownerSub !== caller.sub ? 'deny-owner' : 'allow';
}

/**
 * Env switch (#606): `on` makes `authenticated-read` judge overwrites, deletes and moves like
 * `owner-write` (only the uploader). Off (the default) keeps any signed-in user allowed, as
 * before, and logs the writes it would have refused.
 */
export const AUTHENTICATED_READ_OWNER_WRITE_ENV = 'STORAGE_AUTHENTICATED_READ_OWNER_WRITE';

/**
 * How overwrites, deletes and moves are judged under a rule: `owner` limits them to the object's
 * uploader, `count` allows them but counts the ones `owner` would refuse (#606's switch off), `free`
 * leaves them to the other checks.
 */
export function writeGate(
  mode: StoragePolicyMode | null,
  env: NodeJS.ProcessEnv = process.env,
): 'owner' | 'count' | 'free' {
  if (mode === 'owner-only' || mode === 'owner-write') return 'owner';
  if (mode === 'authenticated-read') return envSwitchOn(env[AUTHENTICATED_READ_OWNER_WRITE_ENV]) ? 'owner' : 'count';
  return 'free';
}

/** Strips a leading slash and refuses path traversal. '' means the whole bucket. */
export function normalisePrefix(raw: unknown): string {
  const value = String(raw ?? '').trim().replace(/^\/+/, '');
  if (value.includes('..') || value.includes('\0')) {
    throw new BadRequestException(coded('STORAGE_PREFIX_INVALID', 'Invalid path prefix'));
  }
  return value;
}

export function isPolicyMode(value: unknown): value is StoragePolicyMode {
  return typeof value === 'string' && (STORAGE_POLICY_MODES as readonly string[]).includes(value);
}

/** The rule a NEW private bucket starts with when the request names none (#320). */
export const NEW_PRIVATE_BUCKET_DEFAULT_MODE: StoragePolicyMode = 'owner-only';

/**
 * Which rule a newly created bucket gets.
 *
 *  - `accessRule: 'default'` (or `'none'`) keeps the rule-less behaviour on purpose;
 *  - a valid mode is used as given;
 *  - nothing named: a public bucket gets no rule (its files are readable at their URL
 *    anyway), a private bucket gets {@link NEW_PRIVATE_BUCKET_DEFAULT_MODE}, so one
 *    signed-in end user can no longer list, overwrite or delete another user's files.
 *
 * Existing buckets are never touched by this; it runs only at creation.
 */
export function initialBucketMode(isPublic: boolean, requested: unknown): StoragePolicyMode | null {
  if (requested === 'default' || requested === 'none') return null;
  if (isPolicyMode(requested)) return requested;
  if (requested !== undefined && requested !== null && requested !== '') {
    throw new BadRequestException(`accessRule must be one of default, ${STORAGE_POLICY_MODES.join(', ')}`);
  }
  return isPublic ? null : NEW_PRIVATE_BUCKET_DEFAULT_MODE;
}

/** How much a rule restricts; of two rules for one place, kept under two spellings of the bucket, the stricter counts. */
const strictness = (mode: string): number => (STORAGE_POLICY_MODES as readonly string[]).indexOf(mode);

/** Longest matching prefix wins; '' matches everything. Unknown modes count as no rule. */
export function resolveModeFromRows(
  rows: readonly Pick<StoragePolicy, 'bucket' | 'pathPrefix' | 'mode'>[],
  bucket: string,
  key: string,
): StoragePolicyMode | null {
  const cleanKey = (key || '').replace(/^\/+/, '');
  let best: Pick<StoragePolicy, 'pathPrefix' | 'mode'> | null = null;
  for (const row of rows) {
    if (!sameBucketName(row.bucket, bucket)) continue;
    if (row.pathPrefix && !cleanKey.startsWith(row.pathPrefix)) continue;
    if (
      !best ||
      row.pathPrefix.length > best.pathPrefix.length ||
      (row.pathPrefix.length === best.pathPrefix.length && strictness(row.mode) > strictness(best.mode))
    ) {
      best = row;
    }
  }
  if (!best) return null;
  return isPolicyMode(best.mode) ? best.mode : null;
}

@Injectable()
export class StorageAccessService {
  private readonly logger = new Logger(StorageAccessService.name);
  private readonly ownerWriteWouldDeny = new WouldDenyCounter(
    this.logger,
    `${AUTHENTICATED_READ_OWNER_WRITE_ENV}=on would refuse a signed-in user writing over another user's file under authenticated-read`,
  );
  private readonly cache = new Map<string, { at: number; rows: StoragePolicy[] }>();

  constructor(private readonly prisma: PrismaService) {}

  // ── Authorisation mode ──────────────────────────────────

  /**
   * Whether the project authorises storage with its own `storage.objects` policies
   * (`storageAuthz = 'rls'`). Read fresh on every call: a switch to 'rls' must take
   * effect at once. An unknown project counts as 'presets'; the routes 404 it later.
   */
  async isRlsProject(projectId: string): Promise<boolean> {
    const row = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { storageAuthz: true },
    });
    return row?.storageAuthz === 'rls';
  }

  /**
   * The projects/:id/storage routes only know the preset rules above. In an 'rls'
   * project those rules are not the project's authorisation, so a caller they would
   * have to judge (anon key, end-user token) is refused and pointed to storage/v1,
   * which evaluates the project's policies. The service key and dashboard members
   * are not judged by either engine and pass.
   */
  async assertPresetAuthz(caller: StorageCaller, projectId: string): Promise<void> {
    if (isPrivileged(caller)) return;
    if (await this.isRlsProject(projectId)) throw new ForbiddenException(coded('STORAGE_RLS_MODE', RLS_MODE_REFUSAL));
  }

  // ── Rules ───────────────────────────────────────────────

  listPolicies(projectId: string): Promise<StoragePolicy[]> {
    return this.prisma.storagePolicy.findMany({
      where: { projectId },
      orderBy: [{ bucket: 'asc' }, { pathPrefix: 'asc' }],
    });
  }

  async setPolicy(
    projectId: string,
    bucket: string,
    input: { mode: unknown; pathPrefix?: unknown },
    createdBy?: string,
  ): Promise<StoragePolicy> {
    if (!isPolicyMode(input?.mode)) {
      throw new BadRequestException(`mode must be one of ${STORAGE_POLICY_MODES.join(', ')}`);
    }
    const pathPrefix = normalisePrefix(input.pathPrefix);
    const row = await this.prisma.storagePolicy.upsert({
      where: { projectId_bucket_pathPrefix: { projectId, bucket, pathPrefix } },
      create: { projectId, bucket, pathPrefix, mode: input.mode, createdBy: createdBy ?? null },
      update: { mode: input.mode, createdBy: createdBy ?? null },
    });
    // This is now the place's rule: one kept under another spelling of the bucket goes.
    const others = (await this.spellings(projectId, bucket)).filter((name) => name !== bucket);
    if (others.length) await this.prisma.storagePolicy.deleteMany({ where: { projectId, bucket: { in: others }, pathPrefix } });
    this.invalidate(projectId);
    return row;
  }

  /** {@link initialBucketMode}, reachable through the injected service; throws 400 on a bad rule. */
  initialMode(isPublic: boolean, requested: unknown): StoragePolicyMode | null {
    return initialBucketMode(isPublic, requested);
  }

  /** Applies {@link initialBucketMode} to a bucket that was just created. Returns the rule set, or null. */
  async applyInitialRule(
    projectId: string,
    bucket: string,
    isPublic: boolean,
    requested: unknown,
    createdBy?: string,
  ): Promise<StoragePolicyMode | null> {
    const mode = initialBucketMode(isPublic, requested);
    if (!mode) return null;
    await this.setPolicy(projectId, bucket, { mode, pathPrefix: '' }, createdBy);
    return mode;
  }

  async removePolicy(projectId: string, bucket: string, pathPrefix: unknown = ''): Promise<number> {
    const clean = normalisePrefix(pathPrefix);
    const result = await this.prisma.storagePolicy.deleteMany({
      where: { projectId, bucket: { in: await this.spellings(projectId, bucket) }, pathPrefix: clean },
    });
    this.invalidate(projectId);
    return result.count;
  }

  /**
   * Every rule of one bucket, whole-bucket and prefix rules alike. Run when a bucket is deleted, and when one is created
   * under a name that may have held rules before: a rule left behind by a deleted bucket (an `owner-only` rule keeps its old
   * creator) must not reach a new bucket of the same name (#578). Returns how many rules were removed.
   */
  async removeBucketPolicies(projectId: string, bucket: string): Promise<number> {
    const result = await this.prisma.storagePolicy.deleteMany({
      where: { projectId, bucket: { in: await this.spellings(projectId, bucket) } },
    });
    this.invalidate(projectId);
    return result.count;
  }

  /** The names this bucket's rules are kept under, `bucket` first. */
  private async spellings(projectId: string, bucket: string): Promise<string[]> {
    const rows = await this.prisma.storagePolicy.findMany({ where: { projectId }, select: { bucket: true } });
    return [...new Set([bucket, ...rows.map((r) => r.bucket).filter((name) => sameBucketName(name, bucket))])];
  }

  invalidate(projectId: string): void {
    this.cache.delete(projectId);
  }

  /** A project's rules, cached per instance for CACHE_TTL_MS. */
  async policiesFor(projectId: string): Promise<StoragePolicy[]> {
    const hit = this.cache.get(projectId);
    const now = Date.now();
    if (hit && now - hit.at < CACHE_TTL_MS) return hit.rows;
    const rows = await this.prisma.storagePolicy.findMany({ where: { projectId } });
    this.cache.set(projectId, { at: now, rows });
    return rows;
  }

  /** The rule that applies to one key, or null when the bucket has none. */
  async resolveMode(projectId: string, bucket: string, key: string): Promise<StoragePolicyMode | null> {
    const rows = await this.policiesFor(projectId);
    if (rows.length === 0) return null;
    return resolveModeFromRows(rows, bucket, key);
  }

  // ── Checks ──────────────────────────────────────────────

  private refuse(decision: Exclude<AccessDecision, 'allow'>, verb: AccessVerb, key: string): never {
    if (decision === 'deny-anon') {
      throw new ForbiddenException(
        `This location requires a signed-in user to ${verb} "${key}". Send the user's access token as a Bearer token alongside the anon key.`,
      );
    }
    throw new ForbiddenException(`Only the owner of "${key}" can ${verb} it.`);
  }

  assertCanRead(caller: StorageCaller, mode: StoragePolicyMode | null, stat: ObjectStat | null, key: string): void {
    const decision = decide(caller, mode, ownerOf(stat));
    if (decision !== 'allow') this.refuse(decision, 'read', key);
  }

  assertCanDelete(caller: StorageCaller, mode: StoragePolicyMode | null, stat: ObjectStat | null, key: string): void {
    const decision = decide(caller, mode, ownerOf(stat));
    if (decision !== 'allow') this.refuse(decision, 'delete', key);
  }

  /** {@link decideRuleless} as a refusal; for a private bucket with no rule on the key. */
  assertRuleless(caller: StorageCaller, verb: AccessVerb, stat: ObjectStat | null, key: string): void {
    const decision = decideRuleless(caller, verb, ownerOf(stat));
    if (decision !== 'allow') this.refuse(decision, verb, key);
  }

  /** Writing over an existing object counts as touching that object; a new key is free. */
  assertCanOverwrite(
    caller: StorageCaller,
    mode: StoragePolicyMode | null,
    existing: ObjectStat | null,
    key: string,
  ): void {
    if (!existing) return;
    this.assertOwnerWrite(caller, mode, existing, 'overwrite', key);
  }

  /**
   * The owner rule of overwrite, delete and move ({@link writeGate}): under an owner-write rule only
   * the uploader may touch an object (the anon key alone never). With #606's switch off,
   * `authenticated-read` lets the write through and counts a signed-in user touching another
   * user's file.
   */
  private assertOwnerWrite(
    caller: StorageCaller,
    mode: StoragePolicyMode | null,
    stat: ObjectStat | null,
    verb: AccessVerb,
    key: string,
  ): void {
    const gate = writeGate(mode);
    if (gate === 'free') return;
    const decision = decide(caller, 'owner-only', ownerOf(stat));
    if (decision === 'allow') return;
    if (gate === 'owner') this.refuse(decision, verb, key);
    if (decision === 'deny-owner') this.ownerWriteWouldDeny.hit(verb);
  }

  /**
   * The overwrite rule of every write route (single-request upload, resumable session open and
   * complete): in an owner-only location only the owner may replace an object, and in a private
   * bucket with no rule a signed-in end user may not replace another end user's file (#320).
   * A new key is free; the service key and dashboard members are never restricted. `stat` and
   * `bucketIsPrivate` are only called when the answer depends on them.
   */
  async assertCanWriteOver(
    caller: StorageCaller,
    projectId: string,
    bucket: string,
    key: string,
    stat: () => Promise<ObjectStat | null>,
    bucketIsPrivate: () => Promise<boolean>,
  ): Promise<void> {
    if (isPrivileged(caller)) return;
    const mode = await this.resolveMode(projectId, bucket, key);
    if (writeGate(mode) !== 'free') {
      this.assertCanOverwrite(caller, mode, await stat(), key);
      return;
    }
    if (!mode && caller.kind === 'authenticated' && (await bucketIsPrivate())) {
      const existing = await stat();
      if (existing) this.assertRuleless(caller, 'overwrite', existing, key);
    }
  }

  /**
   * Batch check for delete/move: every key under an owner-only rule must be
   * the caller's own. A whole folder cannot be checked cheaply, so folders are
   * refused for restricted callers in owner-only locations.
   */
  async assertCanModifyAll(
    caller: StorageCaller,
    projectId: string,
    bucket: string,
    keys: readonly string[],
    statFn: (key: string) => Promise<ObjectStat | null>,
    verb: 'delete' | 'move',
    /** Whether the bucket is private; asked only for keys no rule covers (#320). */
    bucketIsPrivate?: () => Promise<boolean>,
  ): Promise<void> {
    if (isPrivileged(caller)) return;
    const rows = await this.policiesFor(projectId);
    const hasRules = rows.some((r) => sameBucketName(r.bucket, bucket));
    if (!hasRules && !(bucketIsPrivate && caller.kind === 'authenticated')) return;
    let isPrivate: boolean | undefined;
    for (const raw of keys) {
      const key = (raw || '').replace(/^\/+/, '');
      if (!key) continue;
      const mode = hasRules ? resolveModeFromRows(rows, bucket, key) : null;
      if (!mode && bucketIsPrivate && caller.kind === 'authenticated') {
        isPrivate ??= await bucketIsPrivate();
        if (!isPrivate) continue;
        if (key.endsWith('/')) {
          throw new ForbiddenException(`"${key}" is a folder in a private bucket; ${verb} its files individually.`);
        }
        const stat = await statFn(key);
        if (stat) this.assertRuleless(caller, verb, stat, key);
        continue;
      }
      const gate = writeGate(mode);
      if (gate === 'free') continue;
      if (key.endsWith('/')) {
        if (gate === 'count') continue; // a whole folder is not checked file by file while counting
        const where = mode === 'owner-only' ? 'an owner-only location' : 'a location where only each file\'s owner may change it';
        throw new ForbiddenException(`"${key}" is a folder in ${where}; ${verb} its files individually.`);
      }
      const stat = await statFn(key);
      if (!stat) continue; // nothing there; the store call is a no-op for it
      this.assertOwnerWrite(caller, mode, stat, verb, key);
    }
  }

  /**
   * One folder of a bucket as this caller may see it. Every list route (storage/v1 and
   * projects/:id/storage) goes through here, so the rules cannot drift apart again (#8):
   * a non-owner rule must allow reading the prefix, and in an `owner-only` location a signed-in
   * user sees only their own files and only the folders holding at least one of them.
   */
  async listVisible<T extends { name: string; prefix?: string }>(
    caller: StorageCaller,
    projectId: string,
    bucket: string,
    prefix: string,
    store: {
      list: (prefix: string, recursive: boolean) => Promise<T[]>;
      stat: (key: string) => Promise<ObjectStat | null>;
    },
  ): Promise<T[]> {
    const mode = await this.resolveMode(projectId, bucket, prefix);
    if (mode && mode !== 'owner-only') this.assertCanRead(caller, mode, null, prefix || '/');
    const objects = await store.list(prefix, false);
    return this.filterListing(caller, mode, objects, store.stat, (p) => store.list(p, true));
  }

  /**
   * Narrows a listing to what the caller may see. Only `owner-only` needs it;
   * folder markers (prefixes) are kept so navigation still works.
   */
  async filterListing<T extends { name: string; prefix?: string }>(
    caller: StorageCaller,
    mode: StoragePolicyMode | null,
    objects: T[],
    statFn: (key: string) => Promise<ObjectStat | null>,
    /**
     * Lists every object under a folder prefix. When given, a signed-in caller sees a folder
     * in an owner-only bucket only if it holds at least one of their own objects, so other
     * users' folder names (often their user ids) are not disclosed (#424).
     */
    listUnder?: (prefix: string) => Promise<Array<{ name: string }>>,
  ): Promise<T[]> {
    if (mode !== 'owner-only' || isPrivileged(caller)) return objects;
    if (caller.kind !== 'authenticated') return objects.filter((o) => !!o.prefix);

    const sub = caller.sub;
    const out: T[] = [];
    const files = objects.filter((o) => !o.prefix && o.name);
    const keep = new Set<string>();
    for (let i = 0; i < files.length; i += STAT_BATCH) {
      const batch = files.slice(i, i + STAT_BATCH);
      const stats = await Promise.all(
        batch.map(async (o) => {
          try {
            return await statFn(o.name);
          } catch (err: any) {
            this.logger.debug(`stat failed while filtering listing for ${o.name}: ${err?.message ?? err}`);
            return null;
          }
        }),
      );
      batch.forEach((o, idx) => {
        if (ownerOf(stats[idx]) === sub) keep.add(o.name);
      });
    }
    for (const o of objects) {
      if (o.prefix) {
        if (!listUnder || (await this.folderHoldsOwnObject(o.prefix, sub, statFn, listUnder))) out.push(o);
      } else if (keep.has(o.name)) {
        out.push(o);
      }
    }
    return out;
  }

  /** True when some object under `prefix` is owned by `sub`; scans at most FOLDER_SCAN_LIMIT objects. */
  private async folderHoldsOwnObject(
    prefix: string,
    sub: string,
    statFn: (key: string) => Promise<ObjectStat | null>,
    listUnder: (prefix: string) => Promise<Array<{ name: string }>>,
  ): Promise<boolean> {
    let inside: Array<{ name: string }>;
    try {
      inside = (await listUnder(prefix)).filter((o) => o.name && !o.name.endsWith('/')).slice(0, FOLDER_SCAN_LIMIT);
    } catch (err: any) {
      this.logger.debug(`listing under ${prefix} failed while filtering: ${err?.message ?? err}`);
      return false;
    }
    for (let i = 0; i < inside.length; i += STAT_BATCH) {
      const stats = await Promise.all(
        inside.slice(i, i + STAT_BATCH).map(async (o) => {
          try {
            return await statFn(o.name);
          } catch {
            return null;
          }
        }),
      );
      if (stats.some((st) => ownerOf(st) === sub)) return true;
    }
    return false;
  }
}

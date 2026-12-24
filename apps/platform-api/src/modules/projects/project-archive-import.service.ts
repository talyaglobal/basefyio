import { WalLifecycleService } from '../realtime-data/wal/wal-lifecycle.service';
import {
  BadRequestException,
  HttpException,
  Injectable,
  Optional,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { createReadStream, existsSync } from 'fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { join, relative, resolve, sep } from 'path';
import { promisify } from 'util';
import { execFile } from 'child_process';
import { Readable } from 'stream';
import { Client } from 'pg';
import { ProjectsService } from './projects.service';
import { ProjectActivityKind, ProjectActivityService } from './project-activity.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { BucketNameInUseException, StorageService } from '../storage/storage.service';
import { parseAllowedMimeTypes, parseFileSizeLimit } from '../storage/bucket-limits';
import { PrismaService } from '../../prisma/prisma.service';
import {
  renderDefaultGrantsSql,
  safeDataAccessDefaultsEnabled,
  withDataAccessDefaults,
  type DataAccessFlags,
} from './project-data-access';
import {
  DumpAclRewriter,
  buildExportDumpArgs,
  dumpCarriesAcl,
  renderDropExtraRelationsSql,
  renderRestorePreamble,
  scanDumpFile,
} from './backups/archive-restore-sql';
import { ArchiveTooLargeError, NotAnArchiveError, extractArchive, packDump, saveArchive } from './backups/archive-files';
import { FILE_DETAILS, restoredFiles } from './backups/archive-storage';
import { BackupDecryptError } from './backups/backup-crypto';
import { authUserRestoreWarnings, restoreArchivedUsers } from './backups/restore-auth-users';
import { AuthBanExpiryService } from './auth-ban-expiry.service';
import { ProjectAuthUsersService } from './project-auth-users.service';
import { replayDump } from './backups/dump-replay';
import { installAllowedExtensions } from './project-extension-install';
import { adminLoginFromEnv, dumpFailureReason, resolveDumpLogin } from './backups/dump-login';
import { platformPgChildEnv, platformPgSsl } from '../../common/pg/pg-ssl';
import { coded } from '../../common/errors/coded';

const execFileAsync = promisify(execFile);

type ZipImportMode = 'existing' | 'new';

// An export always carries at least one of these; a ZIP with none would
// otherwise create an empty project (or leave the target untouched) and report success.
const EXPORT_MARKERS = ['manifest.json', 'project.json', 'database/dump.sql'];
/** Same bucket as manual exports, so the rollback copy is listed under Cloud Backups. */
const ROLLBACK_BUCKET = 'bf-platform-exports';

/** What `project.json` of an export tells a restore (the source project row). */
interface ExportedProjectMeta {
  name?: string;
  dbUser?: string;
  dataApiEnabled?: boolean;
  autoGrantNewTables?: boolean;
  rlsOnNewTables?: boolean;
  realtimeBindings?: Array<{ kind?: string; entity?: string }>;
}

/** The source project's Settings → Data access, when the archive carries it. */
export function exportedDataAccess(meta: ExportedProjectMeta | null): Partial<DataAccessFlags> | undefined {
  if (!meta) return undefined;
  const out: Partial<DataAccessFlags> = {};
  if (typeof meta.dataApiEnabled === 'boolean') out.dataApi = meta.dataApiEnabled;
  if (typeof meta.autoGrantNewTables === 'boolean') out.autoGrantNewTables = meta.autoGrantNewTables;
  if (typeof meta.rlsOnNewTables === 'boolean') out.rlsOnNewTables = meta.rlsOnNewTables;
  return Object.keys(out).length ? out : undefined;
}

/** One warning for the tables the restore could not create, naming them (at most 10) and the first reason. */
export function skippedTableWarnings(failed: Array<{ table: string; reason: string }>): string[] {
  if (!failed.length) return [];
  const shown = failed.slice(0, 10).map((f) => f.table);
  const more = failed.length > shown.length ? ` and ${failed.length - shown.length} more` : '';
  return [
    `${failed.length} table(s) were not restored: ${shown.join(', ')}${more}. First error: ${failed[0].reason}`,
  ];
}

const NOT_AN_EXPORT =
  'This ZIP is not a basefyio project export: it has no manifest.json, project.json or database/dump.sql.';

@Injectable()
export class ProjectArchiveImportService {
  private readonly logger = new Logger(ProjectArchiveImportService.name);

  constructor(
    private readonly projectsService: ProjectsService,
    private readonly keycloak: KeycloakAdminService,
    private readonly storage: StorageService,
    private readonly activity: ProjectActivityService,
    private readonly prisma?: PrismaService,
    @Optional() private readonly walLifecycle?: WalLifecycleService,
    @Optional() private readonly authUsers?: ProjectAuthUsersService,
    @Optional() private readonly bans?: AuthBanExpiryService,
  ) {}

  async importArchive(
    file: Express.Multer.File,
    userId: string,
    body: {
      teamId?: string;
      nameMode?: ZipImportMode;
      newProjectName?: string;
      existingProjectId?: string;
      confirmProjectName?: string;
    },
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException(coded('ZIP_REQUIRED', 'ZIP file is required'));
    }
    // Overriding writes into a live project: the caller must type its exact name.
    const existingId = body.existingProjectId?.trim();
    if (existingId) {
      const target = await this.projectsService.getProjectForSupabaseImport(existingId, userId);
      if (body.confirmProjectName?.trim() !== target.name) {
        throw new BadRequestException(
          coded('ZIP_CONFIRM_NAME', 'Type the exact project name to confirm overriding it with this ZIP.'),
        );
      }
    }
    return this.importArchiveBuffer(file.buffer, userId, body);
  }

  async importArchiveBuffer(
    zipBuffer: Buffer,
    userId: string,
    body: {
      teamId?: string;
      nameMode?: ZipImportMode;
      newProjectName?: string;
      existingProjectId?: string;
    },
  ) {
    if (!zipBuffer?.length) {
      throw new BadRequestException(coded('ZIP_REQUIRED', 'ZIP file is required'));
    }
    return this.importArchiveStream(Readable.from([zipBuffer]), userId, body);
  }

  /** Same as {@link importArchiveBuffer} for an archive of any size: it goes to disk, never into memory. */
  async importArchiveStream(
    source: Readable,
    userId: string,
    body: {
      teamId?: string;
      nameMode?: ZipImportMode;
      newProjectName?: string;
      existingProjectId?: string;
    },
  ) {
    if (!body.teamId?.trim() && !body.existingProjectId?.trim()) {
      throw new BadRequestException('teamId is required');
    }

    const tmpRoot = await mkdtemp(join(tmpdir(), 'basefyio-zip-import-'));
    const extractDir = join(tmpRoot, 'extracted');
    await mkdir(extractDir, { recursive: true });

    try {
      const archivePath = join(tmpRoot, 'archive.zip');
      try {
        await saveArchive(source, archivePath);
        await extractArchive(archivePath, extractDir);
      } catch (err) {
        if (err instanceof BackupDecryptError) {
          throw new BadRequestException(coded('ZIP_DECRYPT_FAILED', `This backup could not be decrypted: ${err.message}`, { reason: err.message, problem: err.reason.replace(/-/g, '_') }));
        }
        if (err instanceof ArchiveTooLargeError) throw new BadRequestException(coded('ZIP_TOO_LARGE', 'The archive is too large to import.'));
        if (err instanceof NotAnArchiveError) {
          throw new BadRequestException(coded('ZIP_INVALID', 'The uploaded file is not a valid ZIP archive.'));
        }
        throw err;
      }
      // Unpacked: the disk space is needed for the copy an overwrite saves first.
      await rm(archivePath, { force: true });

      if (!EXPORT_MARKERS.some((m) => existsSync(join(extractDir, m)))) {
        throw new BadRequestException(coded('ZIP_NOT_AN_EXPORT', NOT_AN_EXPORT));
      }

      const metadataPath = join(extractDir, 'project.json');
      let exportedName = 'Imported Project';
      let meta: ExportedProjectMeta | null = null;
      if (existsSync(metadataPath)) {
        try {
          meta = JSON.parse(await readFile(metadataPath, 'utf8')) as ExportedProjectMeta;
        } catch {
          meta = null;
        }
        if (typeof meta?.name === 'string' && meta.name.trim()) {
          exportedName = meta.name.trim();
        }
      }
      let manifest: { databaseAcl?: unknown } | null = null;
      const manifestPath = join(extractDir, 'manifest.json');
      if (existsSync(manifestPath)) {
        try {
          manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
        } catch {
          manifest = null;
        }
      }

      const useExistingProject = !!body.existingProjectId?.trim();
      const finalName =
        body.nameMode === 'new'
          ? body.newProjectName?.trim()
          : exportedName;
      if (!useExistingProject && !finalName) {
        throw new BadRequestException(coded('ZIP_NEW_NAME_REQUIRED', 'newProjectName is required when nameMode is "new"'));
      }

      const project = useExistingProject
        ? await this.projectsService.getProjectForSupabaseImport(
            body.existingProjectId!.trim(),
            userId,
          )
        : await this.projectsService.create(
            // The source project's Data access settings come along (#318).
            { name: finalName!, teamId: body.teamId!.trim(), dataAccess: exportedDataAccess(meta) as any },
            userId,
            'ZIP',
          );

      const warnings: string[] = [];
      let rollbackCopy: string | null = null;

      const dumpPath = join(extractDir, 'database', 'dump.sql');
      if (existsSync(dumpPath)) {
        if (useExistingProject) {
          // Overwrite: the database as it is now, saved before anything is written (#299).
          rollbackCopy = await this.saveRollbackCopy(project, tmpRoot);
        }
        const flags = withDataAccessDefaults(
          useExistingProject ? dataAccessFromRow(project) : exportedDataAccess(meta),
        );
        const scan = await scanDumpFile(dumpPath);
        const withAcl = dumpCarriesAcl(manifest, scan.hasAcl);
        // The dump's CREATE EXTENSION needs a superuser, the project role cannot run it: install the
        // allowlisted ones first, or every table with a column of such a type is skipped.
        const extensionWarnings: string[] = [];
        if (scan.extensions.length) {
          const installed = await installAllowedExtensions(project, scan.extensions);
          for (const name of installed.unsupported) {
            extensionWarnings.push(
              `Extension "${name}" is not available on this platform and was not created; tables and columns that need it are skipped.`,
            );
          }
          for (const problem of installed.problems) extensionWarnings.push(`Extension problem: ${problem}.`);
        }
        const runReplay = () =>
          this.restoreDatabaseDump(project, dumpPath, {
            sourceOwner: typeof meta?.dbUser === 'string' ? meta.dbUser : null,
            withAcl,
            overwrite: useExistingProject,
            relations: scan.relations,
            autoGrantNewTables: flags.autoGrantNewTables,
          });
        // Overwriting a live project: its stream from the database log (if any) stops for the replay.
        const replay =
          useExistingProject && this.walLifecycle ? await this.walLifecycle.withHold(project.id, runReplay) : await runReplay();
        warnings.push(...extensionWarnings);
        warnings.push(...skippedTableWarnings(replay.failedTables));
        if (replay.metaCommandsSkipped > 0) {
          warnings.push(
            `${replay.metaCommandsSkipped} psql command line(s) in database/dump.sql were not run: a restore replays SQL statements only.`,
          );
        }
        if (!withAcl) {
          warnings.push(
            'This backup was taken before table privileges were included in backups: restored tables received the project\'s default API grants. Check Settings → Data access and your table grants.',
          );
        }
      } else {
        warnings.push('database/dump.sql not found in archive, database restore skipped.');
      }

      const authUsersPath = join(extractDir, 'auth', 'users.json');
      if (existsSync(authUsersPath)) {
        const restored = await this.restoreAuthUsers(project.keycloakRealm, authUsersPath, warnings);
        if (restored > 0) {
          warnings.push(
            `${restored} auth user(s) restored without their passwords: backups do not carry password hashes. Each user signs in again after a password reset (Authentication → Users → Reset password).`,
          );
        }
      }

      if (!useExistingProject) {
        await this.restoreRealtimeBindings(project.id, meta, warnings);
      }
      warnings.push('Flows, webhooks and secrets are not part of a backup; recreate them in the restored project.');

      const storageRoot = join(extractDir, 'storage');
      const bucketsPath = join(storageRoot, 'buckets.json');
      if (existsSync(storageRoot) && existsSync(bucketsPath)) {
        await this.restoreStorage(project.id, storageRoot, bucketsPath, warnings);
      }

      await this.activity.append(project.id, {
        userId,
        kind: ProjectActivityKind.PROJECT_ZIP_IMPORTED,
        title: 'Project ZIP imported',
        detail: warnings.length ? `${warnings.length} warning(s)` : null,
        ...(rollbackCopy ? { metadata: { rollbackCopy } } : {}),
      });

      return {
        rollbackCopy,
        project: { id: project.id, name: project.name, slug: project.slug },
        importedName: exportedName,
        appliedName: useExistingProject ? project.name : finalName!,
        warnings,
      };
    } catch (error: any) {
      // A deliberate HTTP answer (402 plan limit, 403 not a member, 409 ...) keeps its status and message;
      // only an unexpected failure becomes a 500. Wrapping every non-400 hid the plan-limit 402 of a
      // restore into a full team behind "Internal server error" (#9).
      if (error instanceof HttpException) throw error;
      throw new InternalServerErrorException(error?.message ? error.message : coded('ZIP_IMPORT_FAILED', 'ZIP import failed'));
    } finally {
      await rm(tmpRoot, { recursive: true, force: true });
    }
  }

  /**
   * Replay the dump as the project's own role (#318, #299): privileges mapped onto this
   * project's roles, no default grants on the restored tables, and on an overwrite the
   * relations the backup does not have dropped first. See archive-restore-sql.ts.
   */
  private async restoreDatabaseDump(
    project: {
      dbHost: string;
      dbPort: number;
      dbUser: string;
      dbPassword: string;
      dbName: string;
    },
    dumpPath: string,
    opts: {
      sourceOwner: string | null;
      withAcl: boolean;
      overwrite: boolean;
      autoGrantNewTables: boolean;
      relations: string[];
    },
  ) {
    const owner = project.dbUser.replace(/[^a-z0-9_]/g, '');
    const before: string[] = [];
    const after: string[] = [];
    if (opts.overwrite) {
      before.push(renderDropExtraRelationsSql(opts.relations));
    }
    if (opts.withAcl) {
      before.push(renderRestorePreamble(owner));
      after.push(renderDefaultGrantsSql(owner, opts.autoGrantNewTables, { reducedGrants: safeDataAccessDefaultsEnabled() }));
    }
    // The dump is untrusted: it never reaches psql (meta-commands would run on this
    // host). Statements go to the server over the driver, as the project's role.
    const rewriter = new DumpAclRewriter({ sourceOwner: opts.sourceOwner, targetOwner: owner });
    const client = new Client({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: project.dbUser,
      password: project.dbPassword,
      database: project.dbName,
      connectionTimeoutMillis: 10_000,
      application_name: 'basefyio-archive-restore',
    });
    let alive = true;
    client.on('error', () => {
      alive = false;
    });
    client.on('end', () => {
      alive = false;
    });
    await client.connect();
    try {
      const result = await replayDump(client, dumpPath, {
        before,
        after,
        rewrite: (line) => rewriter.line(line),
        isAlive: () => alive,
      });
      if (result.errorCount) {
        this.logger.warn(
          `Archive restore into ${project.dbName}: ${result.errorCount} of ${result.statements} statement(s) failed; first: ${result.errors.slice(0, 3).join(' | ')}`,
        );
      }
      return result;
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  /**
   * The rollback point of an overwrite: a plain archive of the current database in the
   * exports bucket, listed under Cloud Backups like any export. No copy, no restore.
   */
  private async saveRollbackCopy(
    project: { id: string; slug?: string; dbHost: string; dbPort: number; dbUser: string; dbPassword: string; dbName: string },
    workDir: string,
  ): Promise<string> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dir = join(workDir, 'rollback');
    await mkdir(join(dir, 'database'), { recursive: true });
    const dumpOut = join(dir, 'database', 'dump.sql');
    const login = resolveDumpLogin(project, adminLoginFromEnv());
    try {
      await execFileAsync('pg_dump', buildExportDumpArgs(login, project.dbName, dumpOut), {
        env: { ...process.env, PGPASSWORD: login.password, PGCONNECT_TIMEOUT: '10', ...platformPgChildEnv(login.host) },
        maxBuffer: 16 * 1024 * 1024,
      });
    } catch (err: any) {
      const reason = dumpFailureReason(err, [login.password, project.dbPassword]);
      throw new InternalServerErrorException(
        coded('RESTORE_COPY_FAILED', `A copy of the current database could not be saved before the restore, so nothing was changed (${reason}).`, { reason }),
      );
    }
    const zipPath = join(dir, 'rollback.zip');
    await packDump(
      dumpOut,
      { formatVersion: 1, exportedAt: new Date().toISOString(), projectId: project.id, databaseAcl: true, rollbackCopy: true },
      zipPath,
    );
    const key = `${project.id}/pre-restore-${project.slug || 'project'}-${stamp}.zip`;
    await this.storage.uploadPlatformFileFromPath(ROLLBACK_BUCKET, key, zipPath, 'application/zip');
    await rm(dir, { recursive: true, force: true });
    return key;
  }

  /** Realtime switches of the source project (`project.json`), for a restore as a new project. */
  private async restoreRealtimeBindings(projectId: string, meta: ExportedProjectMeta | null, warnings: string[]) {
    const bindings = (meta?.realtimeBindings ?? []).filter(
      (b): b is { kind: string; entity: string } =>
        (b?.kind === 'table' || b?.kind === 'collection') && typeof b.entity === 'string' && !!b.entity.trim(),
    );
    if (!bindings.length || !this.prisma) return;
    try {
      await this.prisma.realtimeBinding.createMany({
        data: bindings.map((b) => ({ projectId, kind: b.kind, entity: b.entity })),
        skipDuplicates: true,
      });
    } catch {
      warnings.push('Realtime settings could not be restored; enable realtime on your tables again.');
    }
  }

  private async restoreAuthUsers(
    realmName: string,
    authUsersPath: string,
    warnings: string[],
  ): Promise<number> {
    const users = JSON.parse(await readFile(authUsersPath, 'utf8'));
    if (!Array.isArray(users)) return 0;

    const result = await restoreArchivedUsers(users, {
      importUsers: (batch) => this.keycloak.importRealmUsers(realmName, batch),
      banEndsAt: async (userId, at) => {
        await this.bans
          ?.schedule(realmName, userId, at)
          .catch((err: any) => this.logger.warn(`End of the ban of ${userId} not recorded: ${err?.message ?? err}`));
      },
    });
    warnings.push(...authUserRestoreWarnings(result));
    // The addresses go to the log, not into the answer.
    if (result.existing.length || result.failed.length) {
      this.logger.log(
        `Auth users skipped on restore: ${result.existing.length} already existed (${result.existing.join(', ')}); ${result.failed.length} failed (${result.failed.join(', ')})`,
      );
    }
    if (result.restored > 0 && this.authUsers) {
      // A project that keeps auth.users in its database gets the new accounts there now, not with the hourly pass.
      try {
        const projectId = await this.authUsers.projectForRealm(realmName);
        if (projectId) await this.authUsers.backfill(projectId);
      } catch (err: any) {
        this.logger.warn(`auth.users not refreshed after a restore (realm ${realmName}): ${err?.message ?? err}`);
      }
    }
    return result.restored;
  }

  private async restoreStorage(
    projectId: string,
    storageRoot: string,
    bucketsPath: string,
    warnings: string[],
  ) {
    const raw = await readFile(bucketsPath, 'utf8');
    const buckets = JSON.parse(raw) as Array<{
      name?: string;
      public?: boolean;
      fileSizeLimit?: unknown;
      allowedMimeTypes?: unknown;
    }>;
    if (!Array.isArray(buckets)) return;
    const details = await readFile(join(storageRoot, FILE_DETAILS), 'utf8').then(JSON.parse).catch(() => null);
    const restored = restoredFiles(details);

    for (const bucket of buckets) {
      const bucketName = bucket.name?.trim();
      if (!bucketName) continue;
      let created = false;
      try {
        await this.storage.createBucket(projectId, undefined, bucketName, !!bucket.public);
        created = true;
      } catch (err: any) {
        // Bucket may already exist; one of another name under the same storage name is not this one.
        if (err instanceof BucketNameInUseException) {
          warnings.push(`Storage bucket skipped: ${err.message}`);
          continue;
        }
      }

      // The name comes from the uploaded archive, and createBucket above is
      // wrapped in a bare catch, so its validation cannot be relied on here.
      // join() normalises "..", which let a crafted archive walk out of the
      // extraction directory and read the container filesystem — every
      // tenant's database password among it, echoed back through the
      // per-object warnings. Resolve, then require the result to stay inside.
      const bucketDir = resolve(storageRoot, bucketName);
      const root = resolve(storageRoot);
      if (bucketDir !== root && !bucketDir.startsWith(root + sep)) {
        warnings.push(`Storage bucket skipped: "${bucketName}" resolves outside the archive`);
        continue;
      }
      const files = existsSync(bucketDir) ? await this.listFiles(bucketDir) : [];
      for (const filePath of files) {
        const objectPath = relative(bucketDir, filePath).replace(/\\/g, '/');
        const file = restored(bucketName, objectPath);
        try {
          const { size } = await stat(filePath);
          await this.storage.uploadObjectStream(
            projectId,
            undefined,
            bucketName,
            objectPath,
            createReadStream(filePath),
            size,
            file.contentType,
            file.headers,
            true,
            file.userMetadata,
          );
        } catch (err) {
          // Only answers written for users are passed on (a limit, the plan), never an internal error.
          const reason = err instanceof HttpException && err.getStatus() < 500 ? `: ${err.message}` : '';
          warnings.push(`Storage object skipped: ${bucketName}/${objectPath}${reason}`);
        }
      }

      // A new bucket gets its limits back; after its files, which were accepted under them or before them.
      if (created) {
        try {
          await this.storage.setBucketLimits(projectId, bucketName, {
            fileSizeLimit: parseFileSizeLimit(bucket.fileSizeLimit ?? null),
            allowedMimeTypes: parseAllowedMimeTypes(bucket.allowedMimeTypes ?? null),
          });
        } catch {
          warnings.push(`The file size and type limits of bucket "${bucketName}" were not restored; set them again under Storage.`);
        }
      }
    }
  }

  private async listFiles(dir: string): Promise<string[]> {
    const entries = await readdir(dir);
    const files: string[] = [];
    for (const entry of entries) {
      const fullPath = resolve(dir, entry);
      const st = await stat(fullPath);
      if (st.isDirectory()) {
        files.push(...(await this.listFiles(fullPath)));
      } else if (st.isFile()) {
        files.push(fullPath);
      }
    }
    return files;
  }
}


/** A project row's Data access flags (only the columns that are present). */
function dataAccessFromRow(row: {
  dataApiEnabled?: boolean | null;
  autoGrantNewTables?: boolean | null;
  rlsOnNewTables?: boolean | null;
}): Partial<DataAccessFlags> {
  const out: Partial<DataAccessFlags> = {};
  if (typeof row.dataApiEnabled === 'boolean') out.dataApi = row.dataApiEnabled;
  if (typeof row.autoGrantNewTables === 'boolean') out.autoGrantNewTables = row.autoGrantNewTables;
  if (typeof row.rlsOnNewTables === 'boolean') out.rlsOnNewTables = row.rlsOnNewTables;
  return out;
}


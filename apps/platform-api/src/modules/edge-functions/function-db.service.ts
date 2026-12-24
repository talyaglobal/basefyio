import { BadRequestException, ForbiddenException, Injectable, InternalServerErrorException, Logger, NotFoundException, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { decryptField } from '../../common/crypto/field-crypto';
import { PgBouncerService } from '../pgbouncer/pgbouncer.service';
import { ProjectExtraRoleService, type ExtraRoleMember } from '../projects/project-extra-role.service';
import { ProjectProvisioningService } from '../projects/project-provisioning.service';
import { FunctionEnvStampService } from './function-env-stamp.service';
import { auditFunctions } from './functions-audit';
import { coded } from '../../common/errors/coded';

/**
 * The direct database path of a project's functions (Stage 17, owner decision O4 of 2026-12-17).
 *
 * Off by default, per project, and only while the server allows it (EDGE_FUNCTIONS_DB_PATH). Turned on, the project
 * gets one platform-managed login role (`kb_fn_<hex>`, a `ProjectExtraRole` of kind `function`, so the pooler's
 * userlist, encryption at rest and project teardown already cover it) and its functions get BASEFYIO_DB_URL. The role:
 *   - is never a superuser, never BYPASSRLS, owns nothing, can only CONNECT to the project's own database;
 *   - access `rls` (the default): a member of anon and authenticated only (INHERIT FALSE, SET TRUE), every session
 *     starts as anon, so the project's row-level security decides; it can never become service_role or the owner;
 *   - access `service`: also a member of service_role, and sessions start as service_role (the same rights as the
 *     service key the function already holds);
 *   - has a connection cap (CONNECTION LIMIT) and statement, idle-in-transaction and lock timeouts.
 * The egress proxy pins every tunnel to this role and this database, so the URL reaches nothing else.
 */
export const DB_MODULE_KEY = 'edge_functions_db';
export const DB_ROLE_KIND = 'function';
export const DB_ALIAS = 'basefyio-db.internal';
export const DB_ALIAS_PORT = 6432;
export type DbAccess = 'rls' | 'service';

/** Run-time limits of the functions role (ms). A function may lower or raise them per transaction with SET LOCAL. */
export const FUNCTION_DB_ROLE_SETTINGS = { statementTimeoutMs: 60_000, idleInTransactionSessionTimeoutMs: 30_000, lockTimeoutMs: 10_000 };

export interface FunctionDbState {
  /** The server offers the path (EDGE_FUNCTIONS_DB_PATH and an egress proxy). */
  available: boolean;
  enabled: boolean;
  access: DbAccess | null;
  /** The role name (not secret); the password is only ever in the function's environment. */
  role: string | null;
  maxConnections: number;
}

export interface FunctionDbCredentials {
  dbName: string;
  roleName: string;
  password: string;
  access: DbAccess;
}

/** The project's stored choice, or null when the path is off. */
export function dbPathSetting(modules: unknown): { access: DbAccess } | null {
  const raw = modules && typeof modules === 'object' && !Array.isArray(modules) ? (modules as Record<string, unknown>)[DB_MODULE_KEY] : undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const access = (raw as { access?: unknown }).access;
  return access === 'rls' || access === 'service' ? { access } : null;
}

/** The URL a function gets: plain Postgres to the egress proxy, which speaks TLS to the pooler. */
export function functionDbUrl(c: FunctionDbCredentials): string {
  return `postgresql://${c.roleName}:${encodeURIComponent(c.password)}@${DB_ALIAS}:${DB_ALIAS_PORT}/${c.dbName}?sslmode=disable`;
}

const MEMBERS: Record<DbAccess, ExtraRoleMember[]> = { rls: ['anon', 'authenticated'], service: ['anon', 'authenticated', 'service_role'] };
const DEFAULT_ROLE: Record<DbAccess, ExtraRoleMember> = { rls: 'anon', service: 'service_role' };
const IDENT = /^[a-z0-9_]{1,63}$/;

@Injectable()
export class FunctionDbService {
  private readonly logger = new Logger(FunctionDbService.name);
  /** Decrypted credentials per project, checked against the stored row's update time. */
  private readonly cache = new Map<string, { at: number; creds: FunctionDbCredentials | null }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly extraRole: ProjectExtraRoleService,
    private readonly provisioning: ProjectProvisioningService,
    @Optional() private readonly pgbouncer?: PgBouncerService,
    @Optional() private readonly envStamp?: FunctionEnvStampService,
  ) {}

  /** The server offers the path: the switch, and an egress proxy with a key (the only way a sandbox gets out). */
  available(): boolean {
    return this.config.get<boolean>('edgeFunctions.dbPath') === true && !!this.config.get<string>('edgeFunctions.egressKey') && !!this.config.get<string>('edgeFunctions.egressProxyUrl');
  }

  maxConnections(): number {
    const n = Math.trunc(Number(this.config.get<number>('edgeFunctions.dbMaxConnections') ?? 5));
    return Number.isFinite(n) ? Math.min(Math.max(n, 1), 20) : 5;
  }

  async state(projectId: string): Promise<FunctionDbState> {
    const p = await this.prisma.project.findUnique({ where: { id: projectId }, select: { modules: true } });
    const setting = this.available() ? dbPathSetting(p?.modules) : null;
    const row = setting ? await this.prisma.projectExtraRole.findFirst({ where: { projectId, kind: DB_ROLE_KIND }, select: { roleName: true } }) : null;
    return { available: this.available(), enabled: !!(setting && row), access: setting && row ? setting.access : null, role: row?.roleName ?? null, maxConnections: this.maxConnections() };
  }

  /**
   * Turn the path on (or change its access) or off. The caller has checked the gates and the credentials permission.
   * Body: `{ "enabled": true, "access": "rls" | "service" }` or `{ "enabled": false }`.
   */
  async set(projectId: string, body: unknown, userId: string | undefined, via: 'session' | 'token' = 'session'): Promise<FunctionDbState> {
    const b = (body ?? {}) as { enabled?: unknown; access?: unknown };
    if (typeof b.enabled !== 'boolean') throw new BadRequestException('Send { "enabled": true, "access": "rls" } (or "service"), or { "enabled": false }.');
    if (!b.enabled) {
      await this.disable(projectId);
      await auditFunctions(this.prisma, this.logger, { userId, via, action: 'functions.db_path_off', projectId, severity: 'HIGH' });
      return this.state(projectId);
    }
    if (!this.available()) throw new ForbiddenException(coded('FUNCTION_DB_NOT_AVAILABLE', 'The database path for functions is not available on this server.'));
    const access = b.access === undefined ? 'rls' : b.access;
    if (access !== 'rls' && access !== 'service') throw new BadRequestException('access must be "rls" (row-level security, starts as anon) or "service" (starts as service_role).');
    await this.enable(projectId, access);
    await auditFunctions(this.prisma, this.logger, { userId, via, action: 'functions.db_path_on', projectId, metadata: { access }, severity: 'HIGH' });
    return this.state(projectId);
  }

  private async project(projectId: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { id: true, dbName: true, dbUser: true, dbHost: true, dbPort: true, status: true, rlsBootstrappedAt: true, modules: true, infrastructure: { select: { pgAdminUser: true, pgAdminPassword: true } } },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    return project;
  }

  private async enable(projectId: string, access: DbAccess): Promise<void> {
    const project = await this.project(projectId);
    if (project.status !== 'ACTIVE') throw new BadRequestException(coded('FUNCTION_PROJECT_NOT_ACTIVE', 'The project is not active.'));
    if (!project.rlsBootstrappedAt) throw new BadRequestException(coded('FUNCTION_DB_ROLES_MISSING', 'The database roles (anon, authenticated, service_role) are not installed in this project yet; open the Data API page once, then try again.'));
    if (!IDENT.test(project.dbName)) throw new BadRequestException(coded('FUNCTION_DB_UNREACHABLE', 'This project database cannot be reached by the functions path.'));
    // The pooler serves the shared cluster only; a project on a dedicated database host is not behind it.
    const sharedHost = this.config.get<string>('database.host') || 'localhost';
    const sharedPort = Number(this.config.get<number>('database.port') ?? 5432);
    if (project.dbHost !== sharedHost || Number(project.dbPort) !== sharedPort) {
      throw new BadRequestException(coded('FUNCTION_DB_SHARED_ONLY', 'The database path for functions is available for projects on the shared database cluster only.'));
    }
    const target = this.provisioning.resolveAdminTarget(project as any);
    const existing = await this.prisma.projectExtraRole.findFirst({ where: { projectId, kind: DB_ROLE_KIND } });
    const previous = dbPathSetting((project as { modules?: unknown }).modules)?.access ?? null;
    const roleName = existing?.roleName ?? `kb_fn_${randomBytes(5).toString('hex')}`;
    // A change of access keeps the credential; a first turn-on makes one.
    const password = (existing?.password && decryptField(existing.password)) || randomBytes(24).toString('base64url');
    try {
      await this.extraRole.provision({
        ...target,
        dbName: project.dbName,
        roleName,
        rolePassword: password,
        memberOf: MEMBERS[access],
        settings: FUNCTION_DB_ROLE_SETTINGS,
        mustNotExist: !existing,
      });
      await this.extraRole.setLoginDefaults({ ...target, roleName, defaultRole: DEFAULT_ROLE[access], connectionLimit: this.maxConnections() });
      // From service to rls (or from an unknown state): sessions opened as service_role keep that role until they end,
      // and the pooler keeps its server connections open, so every open session of the role ends now. New ones start
      // as anon (the login default above); the role keeps its LOGIN.
      if (existing && access === 'rls' && previous !== 'rls') {
        const ended = await this.extraRole.endSessions({ ...target, roleName, keepLogin: true });
        if (ended) this.logger.log(`Functions database role ${roleName}: ${ended} session(s) ended after the change to rls`);
      }
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      throw new InternalServerErrorException(coded('FUNCTION_DB_ROLE_FAILED', `The functions database role could not be set up: ${err?.message ?? err}`, { reason: err?.message ?? err }));
    }
    const data = { label: 'Functions database path (managed)', roleName, password, memberOf: MEMBERS[access].join(','), settings: FUNCTION_DB_ROLE_SETTINGS as any, kind: DB_ROLE_KIND };
    if (existing) await this.prisma.projectExtraRole.update({ where: { id: existing.id }, data });
    else await this.prisma.projectExtraRole.create({ data: { projectId, ...data } });
    await this.writeSetting(projectId, { access });
    await this.afterChange(projectId);
  }

  private async disable(projectId: string): Promise<void> {
    const project = await this.project(projectId);
    const rows = await this.prisma.projectExtraRole.findMany({ where: { projectId, kind: DB_ROLE_KIND } });
    // The setting goes first: from here no new environment carries the URL, whatever happens to the role.
    await this.writeSetting(projectId, null);
    for (const row of rows) {
      try {
        const target = this.provisioning.resolveAdminTarget(project as any);
        // Access ends now: no new logins and the open sessions closed, then the role goes.
        await this.extraRole.endSessions({ ...target, roleName: row.roleName });
        const { warnings } = await this.extraRole.drop({ ...target, roleName: row.roleName, dbName: project.dbName, reassignTo: project.dbUser });
        for (const w of warnings) this.logger.warn(`Functions database role ${row.roleName}: ${w}`);
      } catch (err: any) {
        this.logger.warn(`Functions database role ${row.roleName} of project ${projectId} could not be dropped: ${err?.message ?? err}`);
      }
      await this.prisma.projectExtraRole.delete({ where: { id: row.id } });
    }
    await this.afterChange(projectId);
  }

  private async writeSetting(projectId: string, value: { access: DbAccess } | null): Promise<void> {
    // One statement on the JSON column, so a concurrent change of another module key is not lost (F12).
    if (value) {
      await this.prisma.$executeRawUnsafe(
        `UPDATE "projects" SET "modules" = jsonb_set(CASE WHEN jsonb_typeof("modules") = 'object' THEN "modules" ELSE '{}'::jsonb END, ARRAY[$1::text], $2::jsonb, true) WHERE "id" = $3`,
        DB_MODULE_KEY,
        JSON.stringify(value),
        projectId,
      );
    } else {
      await this.prisma.$executeRawUnsafe(
        `UPDATE "projects" SET "modules" = CASE WHEN jsonb_typeof("modules") = 'object' THEN "modules" - $1::text ELSE "modules" END WHERE "id" = $2`,
        DB_MODULE_KEY,
        projectId,
      );
    }
  }

  private async afterChange(projectId: string): Promise<void> {
    this.cache.delete(projectId);
    // The pooler learns the role (or forgets it) before the next call gets the URL.
    try {
      await this.pgbouncer?.regenerateConfig();
    } catch (err: any) {
      this.logger.warn(`PgBouncer config update after a functions database change failed: ${err?.message ?? err}`);
    }
    await this.envStamp?.bump(projectId);
  }

  /** The credentials a function environment gets, or null (off, not offered, or no role). Cached for 30 s. */
  async credentials(projectId: string, modules: unknown): Promise<FunctionDbCredentials | null> {
    if (!this.available()) return null;
    const setting = dbPathSetting(modules);
    if (!setting) return null;
    const hit = this.cache.get(projectId);
    if (hit && Date.now() - hit.at < 30_000 && (hit.creds?.access ?? null) === setting.access) return hit.creds;
    const [row, project] = await Promise.all([
      this.prisma.projectExtraRole.findFirst({ where: { projectId, kind: DB_ROLE_KIND }, select: { roleName: true, password: true } }),
      this.prisma.project.findUnique({ where: { id: projectId }, select: { dbName: true } }),
    ]);
    const password = row?.password ? decryptField(row.password) : null;
    const creds = row && project && password && IDENT.test(row.roleName) && IDENT.test(project.dbName)
      ? { dbName: project.dbName, roleName: row.roleName, password, access: setting.access }
      : null;
    this.cache.set(projectId, { at: Date.now(), creds });
    if (this.cache.size > 2000) this.cache.clear();
    return creds;
  }
}

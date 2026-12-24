import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Pool } from 'pg';
import { PrismaService } from '../../prisma/prisma.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { ProjectRlsRunner } from '../project-db/project-rls-runner';
import { CronLeaderService } from '../cluster/cron-leader.service';
import {
  AUTH_USERS_KIND_SQL,
  AUTH_USERS_STATE_SQL,
  authUserRow,
  ensureAuthUsersStatements,
  KeycloakUserLike,
  upsertAuthUsersSql,
} from './project-auth-users.sql';
import { coded } from '../../common/errors/coded';

export interface AuthUsersStatus {
  enabled: boolean;
  syncedAt: string | null;
  /** Rows in `auth.users` now; null when the table is absent or unreadable. */
  rows: number | null;
  table: 'absent' | 'table' | 'other';
}

export interface BackfillResult {
  users: number;
  written: number;
  skipped: number;
}

const PAGE = 100;
/** Users per sync, so one huge realm cannot hold a connection for long. */
const BACKFILL_MAX_USERS = 100_000;
/**
 * How long a schema change on `auth.users` may wait for its lock. A change that
 * waits on a long transaction holds up every query on the table (and every
 * foreign key check against it) queued behind it; better to give up and retry.
 */
const ENSURE_LOCK_TIMEOUT = '2s';

/**
 * Keeps `auth.users` in a project's database in step with the project's
 * Keycloak realm (#328), for projects that turned it on (off by default).
 *
 * - Every user change made through the platform (sign-up, profile, metadata,
 *   e-mail, anonymous conversion, deletion) reaches `onRealmUserChanged`
 *   through KeycloakAdminService and is written within a moment, so a
 *   `handle_new_user` trigger on `auth.users` fires on sign-up.
 * - Users that appear without the platform (hosted login page, social sign-in)
 *   are written at sign-in and by the hourly reconcile.
 * - `backfill` writes every user of the realm; it runs when the switch is
 *   turned on and on request.
 *
 * It never deletes rows it did not get a deletion for, and a deletion that a
 * foreign key refuses marks the row (`deleted_at`, `banned_until`) instead.
 * A failure is logged and never fails the auth request that caused it.
 */
/**
 * True when the database refused the row itself (a constraint, a value, or the project's own trigger on
 * auth.users), so other rows may still go in. A lost connection, a lock or a missing table is not that.
 */
export function rowRefused(err: any): boolean {
  const code = typeof err?.code === 'string' ? err.code : '';
  if (/^(22|23|P0)/.test(code)) return true;
  // Any other error raised inside a trigger function carries its context.
  return /^(42|44|2[0-9A-F]|0[AL])/.test(code) && /PL\/pgSQL function|SQL function/.test(String(err?.where ?? ''));
}

@Injectable()
export class ProjectAuthUsersService implements OnModuleInit {
  private readonly logger = new Logger('ProjectAuthUsers');
  /** realm -> project id with the switch on (null = off), cached briefly. */
  private readonly realmCache = new Map<string, { projectId: string | null; at: number }>();
  private readonly ensured = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly keycloak: KeycloakAdminService,
    private readonly runner: ProjectRlsRunner,
    @Optional() private readonly leader?: CronLeaderService,
  ) {}

  /** How long a realm's switch state is cached; tests set it to 0. */
  cacheMs = 30_000;

  onModuleInit(): void {
    this.keycloak.onRealmUserChanged?.((realm, userId, kind) => {
      void this.onRealmUserChanged(realm, userId, kind);
    });
  }

  private forgetRealm(projectId: string): void {
    for (const [realm, hit] of this.realmCache) if (hit.projectId === projectId) this.realmCache.delete(realm);
  }

  /** The project whose realm this is, when its `auth.users` sync is on. */
  async projectForRealm(realm: string): Promise<string | null> {
    if (!realm) return null;
    const hit = this.realmCache.get(realm);
    if (hit && Date.now() - hit.at < this.cacheMs) return hit.projectId;
    const row = await this.prisma.project.findFirst({
      where: { keycloakRealm: realm, authUsersSync: true, status: 'ACTIVE' },
      select: { id: true },
    });
    const projectId = row?.id ?? null;
    this.realmCache.set(realm, { projectId, at: Date.now() });
    return projectId;
  }

  async onRealmUserChanged(realm: string, userId: string, kind: 'upsert' | 'delete'): Promise<void> {
    try {
      const projectId = await this.projectForRealm(realm);
      if (!projectId) return;
      if (kind === 'delete') await this.removeUser(projectId, userId);
      else await this.syncUser(projectId, realm, userId);
    } catch (err: any) {
      this.logger.warn(`auth.users ${kind} of ${userId} (realm ${realm}) failed: ${err?.message ?? err}`);
    }
  }

  /**
   * Creates or completes `auth.users`; refuses when something other than a table holds the name.
   * Reads the catalog first and changes only what is missing, so on a table that is already
   * complete it takes no lock at all (it runs on every backfill, hourly).
   */
  async ensureTable(projectId: string, pool?: Pool): Promise<void> {
    const p = pool ?? (await this.runner.getPool(projectId));
    const kind = await p.query<{ kind: string }>(AUTH_USERS_KIND_SQL);
    const k = kind.rows[0]?.kind;
    if (k && k !== 'r' && k !== 'p') {
      throw new ConflictException(
        coded('AUTH_USERS_NOT_A_TABLE', 'auth.users already exists in this database and is not a table (a view?). Rename or drop it, then turn the users table on again.'),
      );
    }
    let existing: Set<string> | null = null;
    let grantsOk = false;
    if (k) {
      const state = await p.query<{ column_name: string; grants_ok: boolean }>(AUTH_USERS_STATE_SQL);
      existing = new Set(state.rows.map((r) => r.column_name));
      grantsOk = state.rows.length > 0 && state.rows.every((r) => r.grants_ok === true);
    }
    const statements = ensureAuthUsersStatements(existing);
    const changesColumns = statements.some((sql) => /^(CREATE TABLE|ALTER TABLE)/.test(sql));
    if (existing && !changesColumns && grantsOk) {
      this.ensured.add(projectId);
      return;
    }
    const client = await p.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL lock_timeout = '${ENSURE_LOCK_TIMEOUT}'`);
      for (const sql of statements) await client.query(sql);
      await client.query('COMMIT');
    } catch (err: any) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (err?.code === '55P03') {
        // lock_not_available: a long transaction holds auth.users. Nothing was changed.
        throw new ConflictException(coded('AUTH_USERS_BUSY', 'auth.users is in use by a long-running transaction; nothing was changed. Try again in a moment.'));
      }
      throw err;
    } finally {
      client.release();
    }
    this.ensured.add(projectId);
  }

  /**
   * Writes a batch; when the database refuses it because of a row, writes the users one by one, so one
   * user the project's trigger or a constraint refuses does not keep the others out. `refused` is the
   * first such error.
   */
  private async writeBatch(pool: Pool, users: KeycloakUserLike[]): Promise<{ written: number; skipped: number; refused?: any }> {
    try {
      return await this.writeUsers(pool, users);
    } catch (err: any) {
      if (!rowRefused(err)) throw err;
      if (users.length === 1) return { written: 0, skipped: 1, refused: err };
    }
    const out: { written: number; skipped: number; refused?: any } = { written: 0, skipped: 0 };
    for (const u of users) {
      try {
        const one = await this.writeUsers(pool, [u]);
        out.written += one.written;
        out.skipped += one.skipped;
      } catch (err: any) {
        if (!rowRefused(err)) throw err;
        out.skipped++;
        out.refused ??= err;
      }
    }
    return out;
  }

  private async writeUsers(pool: Pool, users: KeycloakUserLike[]): Promise<{ written: number; skipped: number }> {
    const rows = users.map((u) => authUserRow(u)).filter((r): r is unknown[] => r !== null);
    const skipped = users.length - rows.length;
    if (rows.length === 0) return { written: 0, skipped };
    await pool.query(upsertAuthUsersSql(rows.length), rows.flat());
    return { written: rows.length, skipped };
  }

  /** Writes one user from the realm; a user the realm no longer has is removed. */
  async syncUser(projectId: string, realm: string, userId: string): Promise<void> {
    const pool = await this.runner.getPool(projectId);
    if (!this.ensured.has(projectId)) await this.ensureTable(projectId, pool);
    const user = await this.keycloak.getRealmUserRepresentation(realm, userId);
    if (!user) {
      await this.removeUser(projectId, userId);
      return;
    }
    try {
      await this.writeUsers(pool, [user as KeycloakUserLike]);
    } catch (err: any) {
      // The table was dropped or renamed since it was ensured: ensure it again next time.
      if (err?.code === '42P01' || err?.code === '42703') this.ensured.delete(projectId);
      throw err;
    }
  }

  /** Deletes the row; when a foreign key refuses, marks it deleted and banned instead. */
  async removeUser(projectId: string, userId: string): Promise<'deleted' | 'marked' | 'absent'> {
    if (!/^[0-9a-f-]{36}$/i.test(userId)) return 'absent';
    const pool = await this.runner.getPool(projectId);
    try {
      const res = await pool.query('DELETE FROM auth.users WHERE id = $1::uuid', [userId]);
      return (res.rowCount ?? 0) > 0 ? 'deleted' : 'absent';
    } catch (err: any) {
      if (err?.code === '42P01') return 'absent'; // no table yet
      if (err?.code !== '23503') throw err; // foreign_key_violation
      await pool.query(
        `UPDATE auth.users SET deleted_at = COALESCE(deleted_at, now()), banned_until = 'infinity', updated_at = now() WHERE id = $1::uuid`,
        [userId],
      );
      return 'marked';
    }
  }

  /** Writes every user of the project's realm; one its database refuses is skipped and counted. Never deletes. */
  async backfill(projectId: string): Promise<BackfillResult> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, keycloakRealm: true, status: true },
    });
    if (!project || project.status !== 'ACTIVE') throw new NotFoundException(coded('PROJECT_NOT_ACTIVE', 'Project not found or inactive'));
    if (!project.keycloakRealm) throw new BadRequestException(coded('AUTH_NOT_SET_UP', 'This project has no auth service yet'));
    const pool = await this.runner.getPool(projectId);
    await this.ensureTable(projectId, pool);

    let users = 0;
    let written = 0;
    let skipped = 0;
    let refused: any;
    for (let first = 0; first < BACKFILL_MAX_USERS; first += PAGE) {
      const page = await this.keycloak.listRealmUsersPage(project.keycloakRealm, first, PAGE);
      const batch = (page?.users ?? []) as KeycloakUserLike[];
      if (batch.length === 0) break;
      users += batch.length;
      const r = await this.writeBatch(pool, batch);
      refused ??= r.refused;
      written += r.written;
      skipped += r.skipped;
      if (batch.length < PAGE) break;
    }
    if (refused && written === 0) {
      throw new ConflictException(
        coded('AUTH_USERS_REFUSED', `Your database refused every user: ${String(refused.message ?? refused).slice(0, 300)}. Check the triggers and constraints on auth.users, then try again.`, { reason: String(refused.message ?? refused).slice(0, 300) }),
      );
    }
    if (refused) this.logger.warn(`auth.users of project ${projectId}: some users were refused by its database (${refused.code})`);
    await this.prisma.project.update({ where: { id: projectId }, data: { authUsersSyncedAt: new Date() } });
    this.logger.log(`auth.users backfill for project ${projectId}: ${written} written, ${skipped} skipped of ${users}`);
    return { users, written, skipped };
  }

  async status(projectId: string): Promise<AuthUsersStatus> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { authUsersSync: true, authUsersSyncedAt: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    let table: AuthUsersStatus['table'] = 'absent';
    let rows: number | null = null;
    try {
      const pool = await this.runner.getPool(projectId);
      const kind = (await pool.query<{ kind: string }>(AUTH_USERS_KIND_SQL)).rows[0]?.kind;
      table = !kind ? 'absent' : kind === 'r' || kind === 'p' ? 'table' : 'other';
      if (table === 'table') {
        rows = Number((await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM auth.users')).rows[0]?.n ?? 0);
      }
    } catch {
      // status stays best-effort
    }
    return {
      enabled: project.authUsersSync === true,
      syncedAt: project.authUsersSyncedAt ? project.authUsersSyncedAt.toISOString() : null,
      rows,
      table,
    };
  }

  /**
   * Turns the sync on (creates the table and writes every user) or off (stops
   * writing; the table and its rows stay, nothing is dropped).
   */
  async setEnabled(projectId: string, enabled: boolean): Promise<AuthUsersStatus & { backfill?: BackfillResult }> {
    if (typeof enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
    let backfill: BackfillResult | undefined;
    if (enabled) {
      // Table and rows first: the switch is saved only once the database accepted them.
      backfill = await this.backfill(projectId);
    }
    await this.prisma.project.update({ where: { id: projectId }, data: { authUsersSync: enabled } });
    this.forgetRealm(projectId);
    this.ensured.delete(projectId);
    return { ...(await this.status(projectId)), ...(backfill ? { backfill } : {}) };
  }

  /**
   * Hourly: users that appeared without the platform (hosted login page, social
   * sign-in) reach the table even if they never signed in through the API.
   * Only projects with the switch on; one at a time; only on the cron leader.
   */
  @Cron('23 * * * *', { name: 'auth-users-reconcile' })
  async reconcile(): Promise<void> {
    if ((process.env.AUTH_USERS_RECONCILE ?? 'on').toLowerCase() === 'off') return;
    // One replica walks the realms, not every replica (and not both colours of a release).
    if (this.leader && !this.leader.isLeader()) return;
    const projects = await this.prisma.project
      .findMany({ where: { authUsersSync: true, status: 'ACTIVE' }, select: { id: true } })
      .catch(() => [] as Array<{ id: string }>);
    for (const p of projects) {
      try {
        await this.backfill(p.id);
      } catch (err: any) {
        this.logger.warn(`auth.users reconcile of project ${p.id} failed: ${err?.message ?? err}`);
      }
    }
  }
}

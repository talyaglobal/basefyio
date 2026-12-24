import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { Pool, PoolClient } from 'pg';
import { RealtimeDataService } from '../realtime-data/realtime-data.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectsService } from './projects.service';
import { RlsContext, PgDbRole } from './public-api.service';
import {
  buildNoSqlFilter,
  buildNoSqlSort,
  buildNoSqlProjection,
} from './nosql-filter.util';
import { mapRestError } from './pg-error.util';
import { assertSafeKeys, collectionEnforcesKeys } from './collection-key-policy';
import { platformPgSsl } from '../../common/pg/pg-ssl';
import { projectDbPassword } from '../../common/pg/project-password';
import { coded } from '../../common/errors/coded';

const NOSQL_SCHEMA = 'nosql';
const VALID_COLLECTION_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const MAX_DOCUMENT_SIZE_BYTES = 16 * 1024 * 1024;

const ALLOWED_ROLES: ReadonlySet<PgDbRole> = new Set<PgDbRole>([
  'anon',
  'authenticated',
  'service_role',
]);

const PG_INSUFFICIENT_PRIVILEGE = '42501';
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

type CollectionOp = 'read' | 'insert' | 'update' | 'delete';

type Row = Record<string, unknown>;

/**
 * The outcome of a write run for realtime: the rows it wrote when the role
 * could read them back (`RETURNING *`), otherwise the ids that must be read
 * back by the owner after commit.
 */
interface WriteOutcome {
  rows: Row[];
  rowCount: number;
  /** Set when RETURNING was refused by row-level security: the ids to read back after commit. */
  readBack?: string[];
}

/** How a role is named to the caller: the key or token it came from. */
function roleLabel(role: PgDbRole): string {
  return role === 'anon' ? 'anon key' : role === 'authenticated' ? 'signed-in user' : role;
}

/**
 * The HTTP error for a failed collection statement (#317, #349). A row-level
 * security refusal used to be read as "the project is missing its RLS roles",
 * which ran the role auto-heal and then answered 500 on every anon write.
 */
export function mapCollectionError(e: any, collection: string, role: PgDbRole, op: CollectionOp): unknown {
  if (e instanceof Error && 'getStatus' in e) return e;
  if (e?.code === PG_INSUFFICIENT_PRIVILEGE) {
    return new ForbiddenException({
      message:
        `Row-level security on collection "${collection}" does not allow the ${roleLabel(role)} to ${op} documents. ` +
        `Add a policy on nosql."${collection}" for the ${role} role, or call from your server with the service key.`,
      code: 'collection_rls_denied',
    });
  }
  if (e?.code === '42P01') {
    return new NotFoundException(`Collection "${collection}" not found`);
  }
  return mapRestError(e);
}

/** A document body is a JSON object; anything else is a 400 naming what arrived. */
export function assertDocumentBodies(body: unknown): Record<string, unknown>[] {
  const docs = Array.isArray(body) ? body : [body];
  if (body === undefined || body === null || docs.length === 0) {
    throw new BadRequestException('No documents provided: send a JSON object, or an array of objects');
  }
  for (const d of docs) {
    if (d === null || typeof d !== 'object' || Array.isArray(d)) {
      throw new BadRequestException(coded('COLLECTION_DOCUMENT_NOT_OBJECT', 'Each document must be a JSON object'));
    }
  }
  return docs as Record<string, unknown>[];
}

@Injectable()
export class PublicCollectionApiService {
  private readonly logger = new Logger(PublicCollectionApiService.name);

  private readonly poolCache = new Map<string, { pool: Pool; lastUsed: number }>();
  private static readonly POOL_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
  private poolCleanupTimer: ReturnType<typeof setInterval> | null = null;

  private readonly autoHealLastAttemptMs = new Map<string, number>();
  private static readonly AUTO_HEAL_COOLDOWN_MS = 60_000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly projectsService: ProjectsService,
    // Realtime (#435): REST writes to a collection publish change events, as the
    // dashboard's collection writes and the table REST API always did.
    @Optional() private readonly realtimeData?: RealtimeDataService,
  ) {
    this.poolCleanupTimer = setInterval(() => this.evictIdlePools(), 60_000);
  }

  private evictIdlePools(): void {
    const now = Date.now();
    for (const [id, entry] of this.poolCache) {
      if (now - entry.lastUsed > PublicCollectionApiService.POOL_IDLE_TIMEOUT_MS) {
        entry.pool.end().catch((err) =>
          this.logger.warn(`Failed to close idle pool for ${id}: ${err.message}`),
        );
        this.poolCache.delete(id);
      }
    }
  }

  private validateCollectionName(name: string): void {
    if (!VALID_COLLECTION_RE.test(name)) {
      throw new BadRequestException(`Invalid collection name: "${name}"`);
    }
  }

  private qualifiedName(collection: string): string {
    return `"${NOSQL_SCHEMA}"."${collection}"`;
  }

  /* ─────────────── RLS core (mirrors PublicApiService.withRls) ─────────────── */

  private async withRls<T>(
    projectId: string,
    ctx: RlsContext,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    if (!ALLOWED_ROLES.has(ctx.role)) {
      throw new ForbiddenException(`Invalid DB role: ${ctx.role}`);
    }

    try {
      return await this.runRlsTransaction(projectId, ctx, fn);
    } catch (e: any) {
      // Only a refused SET ROLE means the project's RLS roles are missing. A
      // policy refusal of the statement itself is the caller's answer (403).
      if (!(e?.code === PG_INSUFFICIENT_PRIVILEGE && e.__setRoleFailed)) throw e;

      const lastAttempt = this.autoHealLastAttemptMs.get(projectId) ?? 0;
      const sinceMs = Date.now() - lastAttempt;
      if (sinceMs < PublicCollectionApiService.AUTO_HEAL_COOLDOWN_MS) {
        throw new InternalServerErrorException(
          `Project ${projectId} is missing RLS role membership. Auto-heal attempted ${Math.round(sinceMs / 1000)}s ago.`,
        );
      }

      this.autoHealLastAttemptMs.set(projectId, Date.now());
      this.logger.warn(
        `withRls (collections): SET LOCAL ROLE denied for project ${projectId}. Attempting auto-heal.`,
      );

      try {
        const healResult = await this.projectsService.ensureRlsBootstrap(projectId);
        if (!healResult.sentinelPassed) {
          throw new InternalServerErrorException(
            `RLS bootstrap completed but sentinel failed for project ${projectId}.`,
          );
        }
      } catch (healErr: any) {
        if (healErr instanceof InternalServerErrorException) throw healErr;
        throw new InternalServerErrorException(
          `RLS auto-heal failed: ${healErr.message}`,
        );
      }

      this.autoHealLastAttemptMs.delete(projectId);
      return this.runRlsTransaction(projectId, ctx, fn);
    }
  }

  private async runRlsTransaction<T>(
    projectId: string,
    ctx: RlsContext,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const pool = await this.getPool(projectId);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Claims first, as the owner; then the role (see SqlService.runWithRole).
      const claimsJson = ctx.jwtClaims
        ? JSON.stringify(ctx.jwtClaims)
        : '{}';
      await client.query(
        `SELECT set_config('request.jwt.claims', $1, true)`,
        [claimsJson],
      );
      await client.query(
        `SELECT set_config('request.jwt.role', $1, true)`,
        [ctx.role],
      );
      try {
        await client.query(`SET LOCAL ROLE "${ctx.role}"`);
      } catch (roleErr: any) {
        if (roleErr && typeof roleErr === 'object') roleErr.__setRoleFailed = true;
        throw roleErr;
      }

      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      try {
        await client.query('ROLLBACK');
      } catch { /* noop */ }
      throw e;
    } finally {
      client.release();
    }
  }

  private async getPool(projectId: string): Promise<Pool> {
    const cached = this.poolCache.get(projectId);
    if (cached) {
      cached.lastUsed = Date.now();
      return cached.pool;
    }

    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: 'ACTIVE' },
      select: { dbHost: true, dbPort: true, dbUser: true, dbPassword: true, dbName: true },
    });
    if (!project) throw new ForbiddenException(coded('PROJECT_NOT_ACTIVE', 'Project not found or inactive'));

    const pool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: project.dbUser,
      password: projectDbPassword(this.prisma, projectId, project.dbPassword),
      database: project.dbName,
      statement_timeout: 15_000,
      max: 5,
      idleTimeoutMillis: 30_000,
    });

    this.poolCache.set(projectId, { pool, lastUsed: Date.now() });
    return pool;
  }

  /* ─────────────── Realtime ─────────────── */

  /**
   * Run a write with `RETURNING *`, so realtime gets the written rows. Under
   * row-level security a RETURNING also needs the role's SELECT policy: a role
   * that may insert or update but not read would be refused (42501) where the
   * plain write succeeds. Then the write is rolled back to a savepoint and run
   * again without RETURNING — exactly the statement it always was — and the
   * caller reads the rows back for realtime after commit.
   */
  private async writeReturning(
    client: PoolClient,
    sql: string,
    params: unknown[],
    representation: boolean,
  ): Promise<{ rows: Row[]; rowCount: number; returned: boolean }> {
    // The caller asked for the rows: a refusal is its answer (403), as before.
    if (representation) {
      const res = await client.query(`${sql} RETURNING *`, params);
      return { rows: res.rows ?? [], rowCount: res.rowCount ?? res.rows?.length ?? 0, returned: true };
    }
    await client.query('SAVEPOINT bf_rt');
    try {
      const res = await client.query(`${sql} RETURNING *`, params);
      await client.query('RELEASE SAVEPOINT bf_rt');
      return { rows: res.rows ?? [], rowCount: res.rowCount ?? res.rows?.length ?? 0, returned: true };
    } catch (e: any) {
      if (e?.code !== PG_INSUFFICIENT_PRIVILEGE) throw e;
      await client.query('ROLLBACK TO SAVEPOINT bf_rt');
      const res = await client.query(sql, params);
      return { rows: [], rowCount: res.rowCount ?? 0, returned: false };
    }
  }

  /**
   * Publish the change events of a committed write. Rows the writer could not
   * read back are read as the project owner here; each subscriber still
   * receives only what its own role may read (the realtime policy filter).
   * Never fails the write.
   */
  private async publish(
    projectId: string,
    collection: string,
    type: 'INSERT' | 'UPDATE' | 'DELETE',
    outcome: WriteOutcome,
  ): Promise<void> {
    if (!this.realtimeData) return;
    try {
      let rows = outcome.rows;
      if (outcome.readBack?.length) {
        if (type === 'DELETE') {
          rows = outcome.readBack.map((id) => ({ id }));
        } else {
          const pool = await this.getPool(projectId);
          const res = await pool.query(`SELECT * FROM ${this.qualifiedName(collection)} WHERE id = ANY($1::uuid[])`, [
            outcome.readBack,
          ]);
          rows = res.rows;
        }
      }
      for (const row of rows) {
        this.realtimeData.publishChange(projectId, {
          type,
          kind: 'collection',
          entity: collection,
          ...(type === 'DELETE' ? { old: row, new: null } : { new: row }),
          ...(type === 'UPDATE' && row.id !== undefined ? { old: { id: row.id } } : {}),
        });
      }
    } catch (err: any) {
      this.logger.warn(`realtime publish after collection ${type.toLowerCase()} failed: ${err?.message}`);
    }
  }

  /* ─────────────── Public API methods ─────────────── */

  /** withRls with every failure mapped to a status the caller can act on. */
  private async run<T>(
    projectId: string,
    ctx: RlsContext,
    collection: string,
    op: CollectionOp,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.withRls(projectId, ctx, fn);
    } catch (e) {
      throw mapCollectionError(e, collection, ctx.role, op);
    }
  }

  /**
   * An empty read under row-level security looks like an empty collection.
   * When no policy lets this role read at all, say so (403) instead (#317).
   * A policy that matched no rows still answers an empty list.
   */
  private async assertRoleMayRead(client: PoolClient, collection: string, role: PgDbRole): Promise<void> {
    if (role === 'service_role') return;
    const res = await client.query(
      `SELECT c.relrowsecurity AS rls,
              EXISTS (
                SELECT 1 FROM pg_policies p
                 WHERE p.schemaname = $1 AND p.tablename = $2
                   AND p.cmd IN ('SELECT', 'ALL')
                   AND (p.roles && ARRAY[$3, 'public']::name[])
              ) AS has_policy
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2`,
      [NOSQL_SCHEMA, collection, role],
    );
    const row = res.rows[0];
    if (!row) throw new NotFoundException(`Collection "${collection}" not found`);
    if (row.rls && !row.has_policy) {
      throw mapCollectionError({ code: PG_INSUFFICIENT_PRIVILEGE }, collection, role, 'read');
    }
  }

  /** A malformed id cannot exist: 404, not the Postgres uuid parse error. */
  private assertDocumentId(docId: string): void {
    if (!UUID_RE.test(docId)) throw new NotFoundException(coded('DOCUMENT_NOT_FOUND', `Document "${docId}" not found`, { id: docId }));
  }

  async findDocuments(
    projectId: string,
    collection: string,
    options: {
      filter?: Record<string, unknown>;
      sort?: Record<string, number>;
      project?: Record<string, 0 | 1>;
      limit?: number;
      offset?: number;
    },
    ctx: RlsContext,
  ) {
    this.validateCollectionName(collection);

    return this.run(projectId, ctx, collection, 'read', async (client) => {
      const qualified = this.qualifiedName(collection);
      const { where, params } = buildNoSqlFilter(options.filter);
      const orderBy = buildNoSqlSort(options.sort);
      const projection = buildNoSqlProjection(options.project);

      const selectExpr = projection
        ? `id, ${projection} AS data, created_at, updated_at`
        : '*';
      const whereClause = where ? `WHERE ${where}` : '';
      const limit = Math.min(Math.max(options.limit ?? 50, 1), 1000);
      const offset = Math.max(options.offset ?? 0, 0);

      const limitIdx = params.length + 1;
      const offsetIdx = params.length + 2;

      const dataResult = await client.query(
        // created_at and id break ties, so a sorted list skips no document between pages. Without `sort` the
        // list stays unordered (documented): ordering a large collection makes every page read all of it.
        `SELECT ${selectExpr} FROM ${qualified} ${whereClause} ${orderBy ? `ORDER BY ${orderBy}, created_at, id` : ''} LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        [...params, limit, offset],
      );
      const countResult = await client.query(
        `SELECT COUNT(*)::int AS total FROM ${qualified} ${whereClause}`,
        params,
      );
      const count = countResult.rows[0]?.total ?? 0;
      if (count === 0) await this.assertRoleMayRead(client, collection, ctx.role);

      return { data: dataResult.rows, count };
    });
  }

  async insertDocuments(
    projectId: string,
    collection: string,
    body: unknown,
    returnRepresentation: boolean,
    ctx: RlsContext,
  ) {
    this.validateCollectionName(collection);
    const docs = assertDocumentBodies(body);

    for (const d of docs) {
      const size = Buffer.byteLength(JSON.stringify(d), 'utf8');
      if (size > MAX_DOCUMENT_SIZE_BYTES) {
        throw new BadRequestException('Document exceeds maximum size of 16MB');
      }
    }

    const outcome = await this.run(projectId, ctx, collection, 'insert', async (client): Promise<WriteOutcome> => {
      if (await collectionEnforcesKeys(client, NOSQL_SCHEMA, collection)) assertSafeKeys(docs);
      const qualified = this.qualifiedName(collection);
      const params: unknown[] = [];
      const valueGroups: string[] = [];

      for (const d of docs) {
        params.push(JSON.stringify(d));
        valueGroups.push(`($${params.length}::jsonb)`);
      }

      const sql = `INSERT INTO ${qualified} (data) VALUES ${valueGroups.join(', ')}`;
      await client.query('SAVEPOINT bf_rt');
      try {
        const res = await client.query(`${sql} RETURNING *`, params);
        await client.query('RELEASE SAVEPOINT bf_rt');
        return { rows: res.rows ?? [], rowCount: res.rowCount ?? res.rows?.length ?? 0 };
      } catch (e: any) {
        // Asked for the rows, a refusal is the answer (403), as before.
        if (e?.code !== PG_INSUFFICIENT_PRIVILEGE || returnRepresentation) throw e;
        await client.query('ROLLBACK TO SAVEPOINT bf_rt');
      }
      // The role may insert but not read its rows back: name the ids here, so
      // the answer and realtime still know them (the default is gen_random_uuid()).
      const ids = docs.map(() => randomUUID());
      const withIds: unknown[] = [];
      const idGroups = docs.map((d, i) => {
        withIds.push(ids[i], JSON.stringify(d));
        return `($${withIds.length - 1}::uuid, $${withIds.length}::jsonb)`;
      });
      await client.query('SAVEPOINT bf_rt');
      try {
        const res = await client.query(`INSERT INTO ${qualified} (id, data) VALUES ${idGroups.join(', ')}`, withIds);
        await client.query('RELEASE SAVEPOINT bf_rt');
        return { rows: [], rowCount: res.rowCount ?? docs.length, readBack: ids };
      } catch (e: any) {
        if (e?.code === PG_INSUFFICIENT_PRIVILEGE) throw e;
        // A collection whose `id` is not a uuid: the plain insert, as before.
        await client.query('ROLLBACK TO SAVEPOINT bf_rt');
      }
      const res = await client.query(sql, params);
      return { rows: [], rowCount: res.rowCount ?? 0 };
    });
    void this.publish(projectId, collection, 'INSERT', outcome);
    if (returnRepresentation) return outcome.rows;
    // The new documents' ids, so a client can update one at once.
    const ids = outcome.rows.length ? outcome.rows.map((r) => r.id) : outcome.readBack;
    return ids?.length ? { count: outcome.rowCount, ids } : { count: outcome.rowCount };
  }

  async findDocumentById(
    projectId: string,
    collection: string,
    docId: string,
    ctx: RlsContext,
  ) {
    this.validateCollectionName(collection);
    this.assertDocumentId(docId);

    return this.run(projectId, ctx, collection, 'read', async (client) => {
      const result = await client.query(
        `SELECT * FROM ${this.qualifiedName(collection)} WHERE id = $1`,
        [docId],
      );
      if (result.rowCount === 0) {
        throw new NotFoundException(coded('DOCUMENT_NOT_FOUND', `Document "${docId}" not found`, { id: docId }));
      }
      return result.rows[0];
    });
  }

  async updateDocument(
    projectId: string,
    collection: string,
    docId: string,
    update: Record<string, unknown>,
    returnRepresentation: boolean,
    ctx: RlsContext,
  ) {
    this.validateCollectionName(collection);
    this.assertDocumentId(docId);
    if (Array.isArray(update)) throw new BadRequestException('The document must be a JSON object');
    assertDocumentBodies(update);

    const outcome = await this.run(projectId, ctx, collection, 'update', async (client): Promise<WriteOutcome> => {
      if (await collectionEnforcesKeys(client, NOSQL_SCHEMA, collection)) assertSafeKeys([update]);
      const result = await this.writeReturning(
        client,
        `UPDATE ${this.qualifiedName(collection)}
         SET data = data || $1::jsonb, updated_at = now()
         WHERE id = $2`,
        [JSON.stringify(update), docId],
        returnRepresentation,
      );
      if (result.rowCount === 0) {
        throw new NotFoundException(coded('DOCUMENT_NOT_FOUND', `Document "${docId}" not found`, { id: docId }));
      }
      return { rows: result.rows, rowCount: result.rowCount, ...(result.returned ? {} : { readBack: [docId] }) };
    });
    void this.publish(projectId, collection, 'UPDATE', outcome);
    return returnRepresentation ? outcome.rows[0] : { count: outcome.rowCount };
  }

  async replaceDocument(
    projectId: string,
    collection: string,
    docId: string,
    newDoc: Record<string, unknown>,
    returnRepresentation: boolean,
    ctx: RlsContext,
  ) {
    this.validateCollectionName(collection);
    this.assertDocumentId(docId);
    if (Array.isArray(newDoc)) throw new BadRequestException('The document must be a JSON object');
    assertDocumentBodies(newDoc);

    const outcome = await this.run(projectId, ctx, collection, 'update', async (client): Promise<WriteOutcome> => {
      if (await collectionEnforcesKeys(client, NOSQL_SCHEMA, collection)) assertSafeKeys([newDoc]);
      const result = await this.writeReturning(
        client,
        `UPDATE ${this.qualifiedName(collection)}
         SET data = $1::jsonb, updated_at = now()
         WHERE id = $2`,
        [JSON.stringify(newDoc), docId],
        returnRepresentation,
      );
      if (result.rowCount === 0) {
        throw new NotFoundException(coded('DOCUMENT_NOT_FOUND', `Document "${docId}" not found`, { id: docId }));
      }
      return { rows: result.rows, rowCount: result.rowCount, ...(result.returned ? {} : { readBack: [docId] }) };
    });
    void this.publish(projectId, collection, 'UPDATE', outcome);
    return returnRepresentation ? outcome.rows[0] : { count: outcome.rowCount };
  }

  async deleteDocument(
    projectId: string,
    collection: string,
    docId: string,
    returnRepresentation: boolean,
    ctx: RlsContext,
  ) {
    this.validateCollectionName(collection);
    this.assertDocumentId(docId);

    const outcome = await this.run(projectId, ctx, collection, 'delete', async (client): Promise<WriteOutcome> => {
      const result = await this.writeReturning(
        client,
        `DELETE FROM ${this.qualifiedName(collection)} WHERE id = $1`,
        [docId],
        returnRepresentation,
      );
      if (result.rowCount === 0) {
        throw new NotFoundException(coded('DOCUMENT_NOT_FOUND', `Document "${docId}" not found`, { id: docId }));
      }
      return { rows: result.rows, rowCount: result.rowCount, ...(result.returned ? {} : { readBack: [docId] }) };
    });
    void this.publish(projectId, collection, 'DELETE', outcome);
    return returnRepresentation ? outcome.rows[0] : { count: outcome.rowCount };
  }
}

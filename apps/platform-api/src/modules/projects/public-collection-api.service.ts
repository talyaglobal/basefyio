import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, PoolClient } from 'pg';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectsService } from './projects.service';
import { RlsContext, PgDbRole } from './public-api.service';
import {
  buildNoSqlFilter,
  buildNoSqlSort,
  buildNoSqlProjection,
} from './nosql-filter.util';
import { mapRestError } from './pg-error.util';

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
      throw new BadRequestException('Each document must be a JSON object');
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
    if (!project) throw new ForbiddenException('Project not found or inactive');

    const pool = new Pool({
      host: project.dbHost,
      port: project.dbPort,
      user: project.dbUser,
      password: project.dbPassword,
      database: project.dbName,
      statement_timeout: 15_000,
      max: 5,
      idleTimeoutMillis: 30_000,
    });

    this.poolCache.set(projectId, { pool, lastUsed: Date.now() });
    return pool;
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
    if (!UUID_RE.test(docId)) throw new NotFoundException(`Document "${docId}" not found`);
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
        `SELECT ${selectExpr} FROM ${qualified} ${whereClause} ${orderBy ? `ORDER BY ${orderBy}` : ''} LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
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

    return this.run(projectId, ctx, collection, 'insert', async (client) => {
      const qualified = this.qualifiedName(collection);
      const params: unknown[] = [];
      const valueGroups: string[] = [];

      for (const d of docs) {
        params.push(JSON.stringify(d));
        valueGroups.push(`($${params.length}::jsonb)`);
      }

      const returning = returnRepresentation ? ' RETURNING *' : '';
      const result = await client.query(
        `INSERT INTO ${qualified} (data) VALUES ${valueGroups.join(', ')}${returning}`,
        params,
      );
      return returnRepresentation ? result.rows : { count: result.rowCount };
    });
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
        throw new NotFoundException(`Document "${docId}" not found`);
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

    return this.run(projectId, ctx, collection, 'update', async (client) => {
      const returning = returnRepresentation ? ' RETURNING *' : '';
      const result = await client.query(
        `UPDATE ${this.qualifiedName(collection)}
         SET data = data || $1::jsonb, updated_at = now()
         WHERE id = $2${returning}`,
        [JSON.stringify(update), docId],
      );
      if (result.rowCount === 0) {
        throw new NotFoundException(`Document "${docId}" not found`);
      }
      return returnRepresentation ? result.rows[0] : { count: result.rowCount };
    });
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

    return this.run(projectId, ctx, collection, 'update', async (client) => {
      const returning = returnRepresentation ? ' RETURNING *' : '';
      const result = await client.query(
        `UPDATE ${this.qualifiedName(collection)}
         SET data = $1::jsonb, updated_at = now()
         WHERE id = $2${returning}`,
        [JSON.stringify(newDoc), docId],
      );
      if (result.rowCount === 0) {
        throw new NotFoundException(`Document "${docId}" not found`);
      }
      return returnRepresentation ? result.rows[0] : { count: result.rowCount };
    });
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

    return this.run(projectId, ctx, collection, 'delete', async (client) => {
      const returning = returnRepresentation ? ' RETURNING *' : '';
      const result = await client.query(
        `DELETE FROM ${this.qualifiedName(collection)} WHERE id = $1${returning}`,
        [docId],
      );
      if (result.rowCount === 0) {
        throw new NotFoundException(`Document "${docId}" not found`);
      }
      return returnRepresentation ? result.rows[0] : { count: result.rowCount };
    });
  }
}

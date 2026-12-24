/**
 * PostgreSQL Data Engine Provider (JSONB-based)
 *
 * Proves the DataEngine abstraction is real. Documents stored in JSONB.
 * Selected by DATA_ENGINE_PROVIDER=postgres.
 *
 * Table layout per project DB:
 *   data_engine.records (id UUID PK, entity TEXT, project_id TEXT, version INT,
 *                        data JSONB, envelope JSONB, created_at, updated_at, deleted_at)
 *
 * Dedicated-collection entities get their own table: data_engine."<entity>"
 */

import { v4 as uuid } from 'uuid';
import type { Pool, PoolClient } from 'pg';
import type { DataEngine, EntityCollection } from '../../interfaces/data-engine';
import { filterToSql, sortToSql } from './postgres-filter';
import {
  DocumentNotFoundError,
  ConcurrencyError,
  TenantNotProvisionedError,
  DocumentTooLargeError,
} from '../../interfaces/data-engine';
import type {
  DataEngineConfig,
  DocResult,
  IsolationTier,
  JsonObject,
  JsonValue,
  Page,
  ProviderCapabilities,
  TenantDataPlane,
  WriteOpts,
  DocumentStatus,
} from '../../interfaces/types';
import type {
  EntityAggregation,
  EntityQuery,
  Filter,
  IndexDef,
  QueryExplainResult,
} from '../../interfaces/query';

const SCHEMA = 'data_engine';
const RECORDS_TABLE = 'records';

export class PostgresDataEngine implements DataEngine {
  private pool: Pool | null = null;

  constructor(private readonly config: DataEngineConfig) {}

  private getPoolFactory(): typeof import('pg').Pool {
    // Dynamic import to honor peerDependency
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pg = require('pg');
    return pg.Pool;
  }

  /** Every project's records sit in one table of config.connectionString, so all of them share one pool. */
  private async getPool(_projectId: string): Promise<Pool> {
    if (this.pool) return this.pool;
    const PoolCtor = this.getPoolFactory();
    const pool = new PoolCtor({
      connectionString: this.config.connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      statement_timeout: 15_000,
    });
    // A dropped idle connection is replaced on the next query; without a listener it would end the process.
    pool.on('error', () => undefined);
    this.pool = pool;
    return pool;
  }

  async provisionTenant(
    projectId: string,
    tier?: IsolationTier,
  ): Promise<TenantDataPlane> {
    const pool = await this.getPool(projectId);
    const client = await pool.connect();
    try {
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
      await client.query(`
        CREATE TABLE IF NOT EXISTS ${SCHEMA}.${RECORDS_TABLE} (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          entity TEXT NOT NULL,
          project_id TEXT NOT NULL,
          version INT NOT NULL DEFAULT 1,
          event_sequence INT NOT NULL DEFAULT 1,
          last_event_id TEXT,
          schema_version INT NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'active',
          data JSONB NOT NULL DEFAULT '{}'::jsonb,
          created_by TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          deleted_at TIMESTAMPTZ
        )
      `);
      // Baseline indexes
      await client.query(`CREATE INDEX IF NOT EXISTS idx_de_records_project_entity ON ${SCHEMA}.${RECORDS_TABLE} (project_id, entity)`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_de_records_project_entity_status ON ${SCHEMA}.${RECORDS_TABLE} (project_id, entity, status)`);
      await client.query(`CREATE INDEX IF NOT EXISTS idx_de_records_data_gin ON ${SCHEMA}.${RECORDS_TABLE} USING GIN (data)`);

      return {
        projectId,
        tier: tier ?? 'shared',
        namespace: SCHEMA,
        provisionedAt: new Date().toISOString(),
      };
    } finally {
      client.release();
    }
  }

  async deprovisionTenant(projectId: string): Promise<void> {
    const pool = await this.getPool(projectId);
    await pool.query(
      `UPDATE ${SCHEMA}.${RECORDS_TABLE} SET status = 'deleted', deleted_at = now() WHERE project_id = $1 AND status != 'deleted'`,
      [projectId],
    );
  }

  collection(projectId: string, entity: string): EntityCollection {
    return new PgEntityCollection(this, projectId, entity, this.config);
  }

  /** One UPDATE: every record of the entity changes its key in a single statement, or none does. */
  async renameEntity(projectId: string, from: string, to: string): Promise<number> {
    const pool = await this.getPool(projectId);
    const res = await pool.query(
      `UPDATE ${SCHEMA}.${RECORDS_TABLE} SET entity = $3 WHERE project_id = $1 AND entity = $2`,
      [projectId, from, to],
    );
    return res.rowCount ?? 0;
  }

  capabilities(): ProviderCapabilities {
    return {
      transactions: true,
      fullTextSearch: false,
      vectorSearch: false,
      ttl: false,
      aggregationPipeline: false,
    };
  }

  async ping(): Promise<boolean> {
    try {
      const pool = await this.getPool('__ping__');
      const result = await pool.query('SELECT 1');
      return result.rowCount === 1;
    } catch {
      return false;
    }
  }

  async aggregate(
    projectId: string,
    aggregation: EntityAggregation,
  ): Promise<Page<JsonObject>> {
    // Basic aggregation support — Phase 4 will add full pipeline compilation
    return { data: [], total: 0, hasMore: false };
  }

  async explain(
    projectId: string,
    query: EntityQuery | EntityAggregation,
  ): Promise<QueryExplainResult> {
    return {
      mode: 'pipeline' in query ? 'aggregation' : 'sql',
      entity: 'entity' in query ? (query as EntityQuery).entity : (query as EntityAggregation).entity,
      selectedPaths: [],
      filterPaths: [],
      unwindPaths: [],
      groupKeys: [],
      sortFields: [],
      matchingIndexes: [],
      recommendedIndexes: [],
      estimatedRisk: 'low',
      usesNestedPaths: false,
      usesArrayPaths: false,
    };
  }

  /** @internal — test/shutdown hook. */
  async _close(): Promise<void> {
    const pool = this.pool;
    this.pool = null;
    await pool?.end();
  }

  /** @internal — exposed for PgEntityCollection */
  async _getPool(projectId: string): Promise<Pool> {
    return this.getPool(projectId);
  }
}

/** Ids are UUIDs; PostgreSQL answers any other text with an error where "not found" is meant. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── PostgreSQL Entity Collection ───────────────────────────

class PgEntityCollection implements EntityCollection {
  constructor(
    private readonly engine: PostgresDataEngine,
    private readonly projectId: string,
    private readonly entity: string,
    private readonly config: DataEngineConfig,
  ) {}

  private async pool(): Promise<Pool> {
    return this.engine._getPool(this.projectId);
  }

  private toDocResult(row: Record<string, unknown>): DocResult {
    const data = (row.data ?? {}) as JsonObject;
    return {
      ...data,
      _id: row.id as string,
      _entity: row.entity as string,
      _projectId: row.project_id as string,
      _schemaVersion: row.schema_version as number,
      _version: row.version as number,
      _lastEventId: (row.last_event_id as string) ?? null,
      _eventSequence: row.event_sequence as number,
      _status: row.status as DocumentStatus,
      _createdAt: (row.created_at as Date).toISOString(),
      _updatedAt: (row.updated_at as Date).toISOString(),
      _createdBy: (row.created_by as string) ?? '',
      _deletedAt: row.deleted_at ? (row.deleted_at as Date).toISOString() : null,
    };
  }

  async insert(doc: JsonObject, opts?: WriteOpts): Promise<DocResult> {
    this.checkDocSize(doc);
    const pool = await this.pool();
    const id = uuid();
    const status = opts?.status ?? 'active';
    const userId = opts?.userId ?? '';

    const result = await pool.query(
      `INSERT INTO ${SCHEMA}.${RECORDS_TABLE}
       (id, entity, project_id, version, event_sequence, schema_version, status, data, created_by)
       VALUES ($1, $2, $3, 1, 1, 1, $4, $5::jsonb, $6)
       RETURNING *`,
      [id, this.entity, this.projectId, status, JSON.stringify(doc), userId],
    );
    return this.toDocResult(result.rows[0]);
  }

  async get(id: string): Promise<DocResult | null> {
    if (!UUID_RE.test(id)) return null;
    const pool = await this.pool();
    const result = await pool.query(
      `SELECT * FROM ${SCHEMA}.${RECORDS_TABLE}
       WHERE id = $1 AND project_id = $2 AND entity = $3 AND status != 'deleted'`,
      [id, this.projectId, this.entity],
    );
    if (result.rowCount === 0) return null;
    return this.toDocResult(result.rows[0]);
  }

  /** Why a write pinned to a version matched nothing: the record moved on, or it is not there. */
  private async missOf(id: string, expected?: number): Promise<Error> {
    if (expected !== undefined) {
      const pool = await this.pool();
      const current = await pool.query(
        `SELECT version FROM ${SCHEMA}.${RECORDS_TABLE}
         WHERE id = $1 AND project_id = $2 AND entity = $3 AND status != 'deleted'`,
        [id, this.projectId, this.entity],
      );
      if (current.rows.length > 0) {
        return new ConcurrencyError(this.entity, id, expected, Number(current.rows[0].version));
      }
    }
    return new DocumentNotFoundError(this.entity, id);
  }

  async update(id: string, patch: JsonObject, opts?: WriteOpts): Promise<DocResult> {
    this.assertId(id);
    this.checkDocSize(patch);
    const pool = await this.pool();

    const result = await pool.query(
      `UPDATE ${SCHEMA}.${RECORDS_TABLE}
       SET data = data || $1::jsonb,
           version = version + 1,
           event_sequence = event_sequence + 1,
           updated_at = now()
       WHERE id = $2 AND project_id = $3 AND entity = $4 AND status != 'deleted'
         AND ($5::int IS NULL OR version = $5::int)
       RETURNING *`,
      [JSON.stringify(patch), id, this.projectId, this.entity, opts?.ifMatch ?? null],
    );
    if (result.rowCount === 0) throw await this.missOf(id, opts?.ifMatch);
    return this.toDocResult(result.rows[0]);
  }

  async replace(id: string, doc: JsonObject, opts?: WriteOpts): Promise<DocResult> {
    this.assertId(id);
    this.checkDocSize(doc);
    const pool = await this.pool();

    const result = await pool.query(
      `UPDATE ${SCHEMA}.${RECORDS_TABLE}
       SET data = $1::jsonb,
           version = version + 1,
           event_sequence = event_sequence + 1,
           updated_at = now()
       WHERE id = $2 AND project_id = $3 AND entity = $4 AND status != 'deleted'
         AND ($5::int IS NULL OR version = $5::int)
       RETURNING *`,
      [JSON.stringify(doc), id, this.projectId, this.entity, opts?.ifMatch ?? null],
    );
    if (result.rowCount === 0) throw await this.missOf(id, opts?.ifMatch);
    return this.toDocResult(result.rows[0]);
  }

  async delete(id: string, opts?: WriteOpts): Promise<void> {
    this.assertId(id);
    const pool = await this.pool();
    const result = await pool.query(
      `UPDATE ${SCHEMA}.${RECORDS_TABLE}
       SET status = 'deleted', deleted_at = now(), version = version + 1, event_sequence = event_sequence + 1, updated_at = now()
       WHERE id = $1 AND project_id = $2 AND entity = $3 AND status != 'deleted'`,
      [id, this.projectId, this.entity],
    );
    if (result.rowCount === 0) throw new DocumentNotFoundError(this.entity, id);
  }

  async purge(id: string): Promise<void> {
    this.assertId(id);
    const pool = await this.pool();
    const result = await pool.query(
      `DELETE FROM ${SCHEMA}.${RECORDS_TABLE} WHERE id = $1 AND project_id = $2 AND entity = $3`,
      [id, this.projectId, this.entity],
    );
    if (result.rowCount === 0) throw new DocumentNotFoundError(this.entity, id);
  }

  async restore(id: string, _opts?: WriteOpts): Promise<DocResult> {
    this.assertId(id);
    const pool = await this.pool();
    const result = await pool.query(
      `UPDATE ${SCHEMA}.${RECORDS_TABLE}
       SET status = 'active', deleted_at = NULL, version = version + 1, event_sequence = event_sequence + 1, updated_at = now()
       WHERE id = $1 AND project_id = $2 AND entity = $3 AND status = 'deleted'
       RETURNING *`,
      [id, this.projectId, this.entity],
    );
    if (result.rowCount === 0) throw new DocumentNotFoundError(this.entity, id);
    return this.toDocResult(result.rows[0]);
  }

  async query(q: EntityQuery): Promise<Page<DocResult>> {
    const pool = await this.pool();
    const params: unknown[] = [this.projectId, this.entity];
    let paramIdx = 3;

    // Base WHERE: mandatory _projectId + _entity
    let where = `project_id = $1 AND entity = $2`;

    // Soft-delete exclusion (default)
    if (!q.includeSoftDeleted) {
      where += ` AND status != 'deleted'`;
    }

    // User filters
    if (q.filter) {
      where += ` AND (${filterToSql(q.filter, params)})`;
      paramIdx = params.length + 1;
    }

    // Sort
    // The id is the last sort key so that two records with the same sort value always come back in
    // the same order; without it a paged listing can repeat or skip a record between pages.
    let orderBy = 'ORDER BY created_at DESC, id ASC';
    if (q.sort && q.sort.length > 0) {
      orderBy = `ORDER BY ${q.sort.map(sortToSql).join(', ')}, id ASC`;
    }

    // Pagination
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 1000);
    const offset = Math.max(q.offset ?? 0, 0);

    // Snapshot filter-only params for the COUNT query BEFORE adding limit/offset
    const countParams = params.slice();

    params.push(limit, offset);
    const limitIdx = paramIdx;
    const offsetIdx = paramIdx + 1;

    const [dataResult, countResult] = await Promise.all([
      pool.query(
        `SELECT * FROM ${SCHEMA}.${RECORDS_TABLE} WHERE ${where} ${orderBy} LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        params,
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total FROM ${SCHEMA}.${RECORDS_TABLE} WHERE ${where}`,
        countParams,
      ),
    ]);

    const total = countResult.rows[0]?.total ?? 0;

    return {
      data: dataResult.rows.map((r: Record<string, unknown>) => this.toDocResult(r)),
      total,
      hasMore: offset + limit < total,
      nextCursor: offset + limit < total ? String(offset + limit) : undefined,
    };
  }

  async count(filter?: Filter): Promise<number> {
    const pool = await this.pool();
    const params: unknown[] = [this.projectId, this.entity];
    let where = `project_id = $1 AND entity = $2 AND status != 'deleted'`;

    if (filter) {
      where += ` AND (${filterToSql(filter, params)})`;
    }

    const result = await pool.query(
      `SELECT COUNT(*)::int AS total FROM ${SCHEMA}.${RECORDS_TABLE} WHERE ${where}`,
      params,
    );
    return result.rows[0]?.total ?? 0;
  }

  async ensureIndexes(defs: IndexDef[]): Promise<void> {
    const pool = await this.pool();
    for (const def of defs) {
      const safeName = def.name.replace(/[^a-zA-Z0-9_]/g, '');
      // Create expression index on JSONB path
      for (const field of def.fields) {
        const expr = `(data->>'${field.path.replace(/'/g, "''")}')`;
        try {
          await pool.query(
            `CREATE INDEX IF NOT EXISTS "de_${safeName}" ON ${SCHEMA}.${RECORDS_TABLE} (${expr})`,
          );
        } catch {
          // Index creation can fail for various reasons; best effort
        }
      }
    }
  }

  private assertId(id: string): void {
    if (!UUID_RE.test(id)) throw new DocumentNotFoundError(this.entity, id);
  }

  private checkDocSize(doc: JsonObject): void {
    const size = Buffer.byteLength(JSON.stringify(doc), 'utf8');
    const maxBytes = this.config.maxDocumentKb * 1024;
    if (size > maxBytes) {
      throw new DocumentTooLargeError(
        Math.ceil(size / 1024),
        this.config.maxDocumentKb,
      );
    }
  }
}

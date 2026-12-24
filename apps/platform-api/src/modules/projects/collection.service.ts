import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, PoolClient } from 'pg';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeDataService } from '../realtime-data/realtime-data.service';
import {
  assertEveryFieldFiltered,
  buildNoSqlFilter,
  buildNoSqlSort,
  buildNoSqlProjection,
} from './nosql-filter.util';
import { collectionNameClash, tableNameClash } from './name-clash';
import { assertSafeKeys, collectionEnforcesKeys } from './collection-key-policy';
import { collectionFieldIndex, collectionGinIndexName, collectionTableStatements } from './collection-ddl';
import { platformPgSsl } from '../../common/pg/pg-ssl';
import { TableLink, addForeignKeySql, createTableSql, ensureUniqueSql } from './relational-ddl';
import { databaseCallFailed } from '../../common/pg/database-unavailable';
import { coded } from '../../common/errors/coded';

export interface CollectionInfo {
  name: string;
  documentCount: number;
}

export interface DocumentResult {
  id: string;
  data: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

const NOSQL_SCHEMA = 'nosql';
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const VALID_COLLECTION_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export interface CollectionIndex {
  name: string;
  definition: string;
  unique: boolean;
  primary: boolean;
  /** Whether DELETE …/indexes/:name accepts it: a field index made through this API. */
  removable: boolean;
}
const MAX_DOCUMENT_SIZE_BYTES = 16 * 1024 * 1024; // 16 MB

/** A document is a JSON object. An array merged into one (`data || '[…]'`) would turn the stored document into an array. */
function assertDocumentObject(doc: unknown): void {
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new BadRequestException(coded('COLLECTION_DOCUMENT_NOT_OBJECT', 'Each document must be a JSON object'));
  }
}

@Injectable()
export class CollectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly realtimeData: RealtimeDataService,
  ) {}

  /* ─────────────── Pool helper (same pattern as ProjectDataService) ─────────────── */

  private async getProjectPool(
    projectId: string,
    userId?: string,
    opts?: { statementTimeoutMs?: number },
  ): Promise<{ pool: Pool; project: any }> {
    const project = await this.prisma.project.findFirst({
      // A sleeping project is still there. The dashboard may browse it while
      // it sleeps; waking is the customer's explicit choice, never a side
      // effect of a read.
      where: { id: projectId, status: { in: ['ACTIVE', 'PAUSED'] } },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));

    if (userId) {
      const membership = await this.prisma.teamMember.findUnique({
        where: { teamId_userId: { teamId: project.teamId, userId } },
      });
      if (!membership) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    }

    const statementTimeoutMs =
      opts?.statementTimeoutMs !== undefined ? opts.statementTimeoutMs : 15_000;

    const pool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort,
      user: project.dbUser,
      password: project.dbPassword,
      database: project.dbName,
      ...(statementTimeoutMs > 0
        ? { statement_timeout: statementTimeoutMs }
        : {}),
    });

    return { pool, project };
  }

  /* ─────────────── Schema bootstrap ─────────────── */

  /** All or nothing: a table must never stay behind with its grants but without row-level security. */
  private async inTransaction(client: PoolClient, statements: string[]): Promise<void> {
    await client.query('BEGIN');
    try {
      for (const sql of statements) await client.query(sql);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    }
  }

  private async ensureNosqlSchema(client: PoolClient): Promise<void> {
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${NOSQL_SCHEMA}`);
    // Grant permissions so RLS roles can access collections
    await client.query(`GRANT USAGE ON SCHEMA ${NOSQL_SCHEMA} TO PUBLIC`);
  }

  /* ─────────────── Validation ─────────────── */

  private validateCollectionName(name: string): void {
    if (!VALID_COLLECTION_RE.test(name)) {
      throw new BadRequestException(
        coded('COLLECTION_NAME_INVALID', `Invalid collection name: "${name}". Must start with a letter or underscore and contain only alphanumeric characters.`, { name }),
      );
    }
  }

  /** A malformed id cannot exist: answer 404 instead of leaking the Postgres uuid parse error. */
  private assertDocumentId(docId: string): void {
    if (!UUID_RE.test(docId)) {
      throw new NotFoundException(coded('DOCUMENT_NOT_FOUND', `Document "${docId}" not found`, { id: docId }));
    }
  }

  private qualifiedName(collection: string): string {
    return `"${NOSQL_SCHEMA}"."${collection}"`;
  }

  /* ─────────────── Collection management ─────────────── */

  async createCollection(
    projectId: string,
    collectionName: string,
    userId?: string,
  ): Promise<{ message: string }> {
    this.validateCollectionName(collectionName);

    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();

    try {
      const clash = await collectionNameClash(client, collectionName);
      if (clash) throw new ConflictException(coded('COLLECTION_NAME_USED_BY_TABLE', clash, { name: collectionName }));

      await this.ensureNosqlSchema(client);

      // Table, strict-keys marker, GIN index, grants, RLS and the service_role policy (collection-ddl.ts).
      await this.inTransaction(client, collectionTableStatements(collectionName));

      return { message: `Collection "${collectionName}" created` };
    } catch (err: any) {
      if (err instanceof BadRequestException || err instanceof ConflictException) throw err;
      if (err.code === '42P07') {
        throw new BadRequestException(
          coded('COLLECTION_EXISTS', `Collection "${collectionName}" already exists`, { collection: collectionName }),
        );
      }
      throw databaseCallFailed('Failed to create collection', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  /**
   * Create a relational table in the project's `public` schema from a typed
   * column spec (used by Blueprint generation). Mirrors createCollection's
   * grants + RLS. Returns {created:false} if the table already exists.
   */
  async createRelationalTable(
    projectId: string,
    tableName: string,
    columns: Array<{ name: string; type: string; nullable: boolean }>,
    userId?: string,
    /** One of `columns`; without it the table gets a generated `id` key. */
    primaryKey?: string,
  ): Promise<{ created: boolean; reason?: string }> {
    this.validateCollectionName(tableName);
    for (const c of columns) this.validateCollectionName(c.name);

    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();
    try {
      const clash = await tableNameClash(client, tableName);
      if (clash) return { created: false, reason: clash };
      const qualified = `"public"."${tableName}"`;
      await this.inTransaction(client, [
        createTableSql(tableName, columns, primaryKey),
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ${qualified} TO anon, authenticated, service_role`,
        `ALTER TABLE ${qualified} ENABLE ROW LEVEL SECURITY`,
        `CREATE POLICY "service_role_all" ON ${qualified} FOR ALL TO service_role USING (true) WITH CHECK (true)`,
      ]);
      return { created: true };
    } catch (err: any) {
      if (err.code === '42P07') return { created: false, reason: 'exists' };
      throw databaseCallFailed(`Failed to create table "${tableName}"`, err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  /**
   * Fill freshly generated tables with the rows of the source file and add the
   * foreign keys of the model (the referenced column gets a UNIQUE constraint first
   * unless it already has one). `linked` lists the foreign keys that were added.
   * Each step is independent: a duplicate key or an orphan value is reported in
   * `notes` and never undoes the tables or the other rows.
   */
  async populateGeneratedTables(
    projectId: string,
    tables: Array<{ name: string; columns: string[]; rows: unknown[][] }>,
    relations: TableLink[],
    userId?: string,
  ): Promise<{ inserted: Record<string, number>; linked: TableLink[]; notes: string[] }> {
    for (const t of tables) {
      this.validateCollectionName(t.name);
      for (const c of t.columns) this.validateCollectionName(c);
    }
    for (const r of relations) {
      for (const n of [r.fromTable, r.fromColumn, r.toTable, r.toColumn]) this.validateCollectionName(n);
    }
    const { pool } = await this.getProjectPool(projectId, userId, { statementTimeoutMs: 120_000 });
    const client = await pool.connect();
    const inserted: Record<string, number> = {};
    const linked: TableLink[] = [];
    const notes: string[] = [];
    try {
      for (const t of tables) {
        inserted[t.name] = 0;
        if (t.rows.length === 0) continue;
        if (t.columns.length === 0) {
          notes.push(`${t.name}: none of the sheet's columns match the table, so no rows were imported`);
          continue;
        }
        const cols = t.columns.map((c) => `"${c}"`).join(', ');
        const perChunk = Math.max(1, Math.floor(60000 / t.columns.length));
        try {
          await client.query('BEGIN');
          for (let i = 0; i < t.rows.length; i += perChunk) {
            const chunk = t.rows.slice(i, i + perChunk);
            const values = chunk
              // Bind parameters `$1, $2, …`; without the `$` the values were literals and every insert failed (#323).
              .map((_, r) => `(${t.columns.map((_c, k) => `$${r * t.columns.length + k + 1}`).join(', ')})`)
              .join(', ');
            await client.query(`INSERT INTO "public"."${t.name}" (${cols}) VALUES ${values}`, chunk.flat());
          }
          await client.query('COMMIT');
          inserted[t.name] = t.rows.length;
        } catch (err: any) {
          await client.query('ROLLBACK').catch(() => undefined);
          notes.push(`${t.name}: rows were not imported (${err.message})`);
        }
      }
      for (const r of relations) {
        const label = `${r.fromTable}.${r.fromColumn} -> ${r.toTable}.${r.toColumn}`;
        try {
          await client.query(ensureUniqueSql(r.toTable, r.toColumn));
          await client.query(addForeignKeySql(r));
          linked.push(r);
        } catch (err: any) {
          notes.push(`Link ${label} was not added (${err.message})`);
        }
      }
      return { inserted, linked, notes };
    } finally {
      client.release();
      await pool.end();
    }
  }

  /**
   * Run a list of DDL statements against the project DB inside a single
   * transaction (used to apply schema migrations). Statements are generated by
   * our own diff engine, never raw user input. Returns the count applied.
   */
  async runStatements(
    projectId: string,
    statements: string[],
    userId?: string,
  ): Promise<{ applied: number }> {
    if (statements.length === 0) return { applied: 0 };
    const { pool } = await this.getProjectPool(projectId, userId, {
      statementTimeoutMs: 60_000,
    });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let applied = 0;
      for (const sql of statements) {
        await client.query(sql);
        applied++;
      }
      await client.query('COMMIT');
      return { applied };
    } catch (err: any) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw databaseCallFailed('Migration failed', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async dropCollection(
    projectId: string,
    collectionName: string,
    userId?: string,
  ): Promise<{ message: string }> {
    this.validateCollectionName(collectionName);

    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();

    try {
      const exists = await client.query(`SELECT to_regclass($1) AS rel`, [
        this.qualifiedName(collectionName),
      ]);
      if (!exists.rows[0]?.rel) {
        throw new NotFoundException(coded('COLLECTION_NOT_FOUND', `Collection "${collectionName}" not found`, { collection: collectionName }));
      }
      await client.query(
        `DROP TABLE IF EXISTS ${this.qualifiedName(collectionName)} CASCADE`,
      );
      return { message: `Collection "${collectionName}" dropped` };
    } finally {
      client.release();
      await pool.end();
    }
  }

  async listCollections(
    projectId: string,
    userId?: string,
  ): Promise<CollectionInfo[]> {
    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();

    try {
      const tables = await client.query(
        `SELECT tablename AS name FROM pg_catalog.pg_tables WHERE schemaname = $1 ORDER BY tablename`,
        [NOSQL_SCHEMA],
      );
      // Use a real COUNT per collection: pg_stat.n_live_tup is only an estimate
      // and reads 0 for freshly-populated collections (no ANALYZE yet), which
      // made the sidebar badge show 0 documents.
      const rows: CollectionInfo[] = [];
      for (const t of tables.rows as { name: string }[]) {
        rows.push({ name: t.name, documentCount: await this.documentCount(client, t.name) });
      }
      return rows;
    } finally {
      client.release();
      await pool.end();
    }
  }

  /** The exact count; the planner's estimate when counting outlives the time limit, so one very large collection does not cost the whole list. */
  private async documentCount(client: PoolClient, collection: string): Promise<number> {
    try {
      const res = await client.query(`SELECT COUNT(*)::int AS n FROM ${this.qualifiedName(collection)}`);
      return res.rows[0]?.n ?? 0;
    } catch (err: any) {
      if (err?.code === '42P01') return 0; // dropped since the list was read
      if (err?.code !== '57014') throw err;
      const res = await client.query(`SELECT GREATEST(reltuples, 0)::float8 AS n FROM pg_class WHERE oid = to_regclass($1)`, [
        this.qualifiedName(collection),
      ]);
      return Math.round(res.rows[0]?.n ?? 0);
    }
  }

  /* ─────────────── Document CRUD ─────────────── */

  async insertDocument(
    projectId: string,
    collectionName: string,
    doc: Record<string, unknown> | Record<string, unknown>[],
    userId?: string,
  ): Promise<DocumentResult[]> {
    this.validateCollectionName(collectionName);
    const docs = Array.isArray(doc) ? doc : [doc];
    if (!docs.length) throw new BadRequestException(coded('COLLECTION_NO_DOCUMENTS', 'No documents provided'));
    docs.forEach(assertDocumentObject);

    // Validate document sizes
    for (const d of docs) {
      const size = Buffer.byteLength(JSON.stringify(d), 'utf8');
      if (size > MAX_DOCUMENT_SIZE_BYTES) {
        throw new BadRequestException(
          coded('COLLECTION_DOCUMENT_TOO_LARGE', `Document exceeds maximum size of ${MAX_DOCUMENT_SIZE_BYTES / (1024 * 1024)}MB`, { max: MAX_DOCUMENT_SIZE_BYTES / (1024 * 1024) }),
        );
      }
    }

    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();

    try {
      if (await collectionEnforcesKeys(client, NOSQL_SCHEMA, collectionName)) assertSafeKeys(docs);
      const qualified = this.qualifiedName(collectionName);
      const params: unknown[] = [];
      const valueGroups: string[] = [];

      for (const d of docs) {
        params.push(JSON.stringify(d));
        valueGroups.push(`($${params.length}::jsonb)`);
      }

      const result = await client.query(
        `INSERT INTO ${qualified} (data) VALUES ${valueGroups.join(', ')} RETURNING *`,
        params,
      );

      for (const row of result.rows) {
        this.realtimeData.publishChange(projectId, {
          type: 'INSERT', kind: 'collection', entity: collectionName, new: row,
        });
      }
      return result.rows;
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      if (err.code === '42P01') {
        throw new NotFoundException(
          coded('COLLECTION_NOT_FOUND', `Collection "${collectionName}" not found`, { collection: collectionName }),
        );
      }
      throw databaseCallFailed('Insert failed', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async findDocuments(
    projectId: string,
    collectionName: string,
    options: {
      filter?: Record<string, unknown>;
      sort?: Record<string, number>;
      project?: Record<string, 0 | 1>;
      limit?: number;
      offset?: number;
    } = {},
    userId?: string,
  ): Promise<{
    data: DocumentResult[];
    total: number;
    limit: number;
    offset: number;
  }> {
    this.validateCollectionName(collectionName);

    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();

    try {
      const qualified = this.qualifiedName(collectionName);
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

      const [dataResult, countResult] = await Promise.all([
        client.query(
          // created_at and id break ties (and order an unsorted list), so paging is stable.
          `SELECT ${selectExpr} FROM ${qualified} ${whereClause} ORDER BY ${orderBy ? `${orderBy}, ` : ''}created_at, id LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
          [...params, limit, offset],
        ),
        client.query(
          `SELECT COUNT(*)::int AS total FROM ${qualified} ${whereClause}`,
          params,
        ),
      ]);

      return {
        data: dataResult.rows,
        total: countResult.rows[0]?.total ?? 0,
        limit,
        offset,
      };
    } catch (err: any) {
      if (err.code === '42P01') {
        throw new NotFoundException(
          coded('COLLECTION_NOT_FOUND', `Collection "${collectionName}" not found`, { collection: collectionName }),
        );
      }
      throw databaseCallFailed('Query failed', err);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async findDocumentById(
    projectId: string,
    collectionName: string,
    docId: string,
    userId?: string,
  ): Promise<DocumentResult> {
    this.validateCollectionName(collectionName);
    this.assertDocumentId(docId);

    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();

    try {
      const result = await client.query(
        `SELECT * FROM ${this.qualifiedName(collectionName)} WHERE id = $1`,
        [docId],
      );

      if (result.rowCount === 0) {
        throw new NotFoundException(coded('DOCUMENT_NOT_FOUND', `Document "${docId}" not found`, { id: docId }));
      }

      return result.rows[0];
    } catch (err: any) {
      if (err instanceof NotFoundException || err instanceof BadRequestException) throw err;
      if (err.code === '42P01') {
        throw new NotFoundException(
          coded('COLLECTION_NOT_FOUND', `Collection "${collectionName}" not found`, { collection: collectionName }),
        );
      }
      throw databaseCallFailed('Query failed', err);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async updateDocument(
    projectId: string,
    collectionName: string,
    docId: string,
    update: Record<string, unknown>,
    userId?: string,
  ): Promise<DocumentResult> {
    this.validateCollectionName(collectionName);
    this.assertDocumentId(docId);
    assertDocumentObject(update);

    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();

    try {
      if (await collectionEnforcesKeys(client, NOSQL_SCHEMA, collectionName)) assertSafeKeys([update]);
      // Merge update into existing data using || operator
      const result = await client.query(
        `UPDATE ${this.qualifiedName(collectionName)}
         SET data = data || $1::jsonb, updated_at = now()
         WHERE id = $2
         RETURNING *`,
        [JSON.stringify(update), docId],
      );

      if (result.rowCount === 0) {
        throw new NotFoundException(coded('DOCUMENT_NOT_FOUND', `Document "${docId}" not found`, { id: docId }));
      }

      this.realtimeData.publishChange(projectId, {
        type: 'UPDATE', kind: 'collection', entity: collectionName,
        new: result.rows[0], old: { id: docId },
      });
      return result.rows[0];
    } catch (err: any) {
      if (err instanceof NotFoundException || err instanceof BadRequestException) throw err;
      if (err.code === '42P01') {
        throw new NotFoundException(
          coded('COLLECTION_NOT_FOUND', `Collection "${collectionName}" not found`, { collection: collectionName }),
        );
      }
      throw databaseCallFailed('Update failed', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async replaceDocument(
    projectId: string,
    collectionName: string,
    docId: string,
    newDoc: Record<string, unknown>,
    userId?: string,
  ): Promise<DocumentResult> {
    this.validateCollectionName(collectionName);
    this.assertDocumentId(docId);
    assertDocumentObject(newDoc);

    const size = Buffer.byteLength(JSON.stringify(newDoc), 'utf8');
    if (size > MAX_DOCUMENT_SIZE_BYTES) {
      throw new BadRequestException(
        coded('COLLECTION_DOCUMENT_TOO_LARGE', `Document exceeds maximum size of ${MAX_DOCUMENT_SIZE_BYTES / (1024 * 1024)}MB`, { max: MAX_DOCUMENT_SIZE_BYTES / (1024 * 1024) }),
      );
    }

    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();

    try {
      if (await collectionEnforcesKeys(client, NOSQL_SCHEMA, collectionName)) assertSafeKeys([newDoc]);
      const result = await client.query(
        `UPDATE ${this.qualifiedName(collectionName)}
         SET data = $1::jsonb, updated_at = now()
         WHERE id = $2
         RETURNING *`,
        [JSON.stringify(newDoc), docId],
      );

      if (result.rowCount === 0) {
        throw new NotFoundException(coded('DOCUMENT_NOT_FOUND', `Document "${docId}" not found`, { id: docId }));
      }

      this.realtimeData.publishChange(projectId, {
        type: 'UPDATE', kind: 'collection', entity: collectionName,
        new: result.rows[0], old: { id: docId },
      });
      return result.rows[0];
    } catch (err: any) {
      if (err instanceof NotFoundException || err instanceof BadRequestException) throw err;
      if (err.code === '42P01') {
        throw new NotFoundException(
          coded('COLLECTION_NOT_FOUND', `Collection "${collectionName}" not found`, { collection: collectionName }),
        );
      }
      throw databaseCallFailed('Replace failed', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async deleteDocument(
    projectId: string,
    collectionName: string,
    docId: string,
    userId?: string,
  ): Promise<{ message: string }> {
    this.validateCollectionName(collectionName);
    this.assertDocumentId(docId);

    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();

    try {
      const result = await client.query(
        `DELETE FROM ${this.qualifiedName(collectionName)} WHERE id = $1 RETURNING *`,
        [docId],
      );

      if (result.rowCount === 0) {
        throw new NotFoundException(coded('DOCUMENT_NOT_FOUND', `Document "${docId}" not found`, { id: docId }));
      }

      this.realtimeData.publishChange(projectId, {
        type: 'DELETE', kind: 'collection', entity: collectionName, old: result.rows[0] ?? { id: docId },
      });
      return { message: 'Document deleted' };
    } catch (err: any) {
      if (err instanceof NotFoundException) throw err;
      if (err.code === '42P01') throw new NotFoundException(coded('COLLECTION_NOT_FOUND', `Collection "${collectionName}" not found`, { collection: collectionName }));
      throw databaseCallFailed('Delete failed', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async deleteDocuments(
    projectId: string,
    collectionName: string,
    filter: Record<string, unknown>,
    userId?: string,
  ): Promise<{ deleted: number }> {
    this.validateCollectionName(collectionName);

    if (!filter || Object.keys(filter).length === 0) {
      throw new BadRequestException(
        coded('COLLECTION_FILTER_REQUIRED', 'A filter is required for bulk delete to prevent accidental data loss'),
      );
    }
    assertEveryFieldFiltered(filter);

    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();

    try {
      const { where, params } = buildNoSqlFilter(filter);
      // The deleted documents are read back only when realtime is on for the
      // collection: a bulk delete of large documents must not load them all.
      const broadcast = await this.realtimeData
        .isEnabled(projectId, 'collection', collectionName)
        .catch(() => false);
      const result = await client.query(
        `DELETE FROM ${this.qualifiedName(collectionName)} WHERE ${where}${broadcast ? ' RETURNING *' : ''}`,
        params,
      );

      for (const row of result.rows ?? []) {
        this.realtimeData.publishChange(projectId, {
          type: 'DELETE', kind: 'collection', entity: collectionName, old: row,
        });
      }
      return { deleted: result.rowCount ?? 0 };
    } catch (err: any) {
      if (err.code === '42P01') {
        throw new NotFoundException(
          coded('COLLECTION_NOT_FOUND', `Collection "${collectionName}" not found`, { collection: collectionName }),
        );
      }
      throw databaseCallFailed('Bulk delete failed', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async countDocuments(
    projectId: string,
    collectionName: string,
    filter?: Record<string, unknown>,
    userId?: string,
  ): Promise<{ count: number }> {
    this.validateCollectionName(collectionName);

    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();

    try {
      const { where, params } = buildNoSqlFilter(filter);
      const whereClause = where ? `WHERE ${where}` : '';
      const result = await client.query(
        `SELECT COUNT(*)::int AS count FROM ${this.qualifiedName(collectionName)} ${whereClause}`,
        params,
      );

      return { count: result.rows[0]?.count ?? 0 };
    } catch (err: any) {
      if (err.code === '42P01') {
        throw new NotFoundException(
          coded('COLLECTION_NOT_FOUND', `Collection "${collectionName}" not found`, { collection: collectionName }),
        );
      }
      throw databaseCallFailed('Count failed', err);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async createIndex(
    projectId: string,
    collectionName: string,
    fieldPath: string,
    userId?: string,
    options: { unique?: unknown } = {},
  ): Promise<{ message: string }> {
    this.validateCollectionName(collectionName);
    // Only plain field indexes are made; a unique one used to be accepted and silently made
    // non-unique (#446), which a caller relying on it would not notice.
    if (options.unique !== undefined && options.unique !== false) {
      throw new BadRequestException(
        coded('COLLECTION_UNIQUE_INDEX_NOT_SUPPORTED', 'Unique indexes are not supported on collections: "unique" must be false or left out. ' +
          'Check for an existing document before you insert, or use a table with a UNIQUE constraint.'),
      );
    }
    // "$" cannot occur in a field name, so "a.b" and "a_b" never share an index name; the same expressions the
    // filter uses, so the planner can use the index (collection-ddl.ts, shared with migrations).
    const index = collectionFieldIndex(collectionName, [fieldPath]);
    if (!index.ok) {
      throw new BadRequestException(
        index.reason === 'too-long' ? coded('COLLECTION_FIELD_PATH_TOO_LONG', `Field path "${fieldPath}" is too long to index`, { field: fieldPath }) : coded('COLLECTION_FIELD_PATH_INVALID', `Invalid field path: "${fieldPath}"`, { field: fieldPath }),
      );
    }

    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();

    try {
      await client.query(index.sql);

      return { message: `Index created on "${collectionName}.${fieldPath}"` };
    } catch (err: any) {
      throw databaseCallFailed('Failed to create index', err, true);
    } finally {
      client.release();
      await pool.end();
    }
  }

  async listIndexes(
    projectId: string,
    collectionName: string,
    userId?: string,
  ): Promise<CollectionIndex[]> {
    this.validateCollectionName(collectionName);
    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();
    try {
      return await this.readIndexes(client, collectionName);
    } finally {
      client.release();
      await pool.end();
    }
  }

  /**
   * Removes one field index. Documents are untouched. The primary key, unique indexes, the
   * collection's own GIN index and indexes made by hand in SQL are refused.
   */
  async removeIndex(
    projectId: string,
    collectionName: string,
    indexName: string,
    userId?: string,
  ): Promise<{ message: string }> {
    this.validateCollectionName(collectionName);
    const { pool } = await this.getProjectPool(projectId, userId);
    const client = await pool.connect();
    try {
      const index = (await this.readIndexes(client, collectionName)).find((i) => i.name === indexName);
      if (!index) throw new NotFoundException(coded('COLLECTION_INDEX_NOT_FOUND', `Index "${indexName}" not found on "${collectionName}"`, { index: indexName, collection: collectionName }));
      if (!index.removable) {
        throw new BadRequestException(
          coded('COLLECTION_INDEX_NOT_REMOVABLE', `Index "${index.name}" cannot be removed here: only field indexes made through this API can.`, { index: index.name }),
        );
      }
      await client.query(`DROP INDEX IF EXISTS "${NOSQL_SCHEMA}"."${index.name.replace(/"/g, '""')}"`);
      return { message: `Index "${index.name}" removed` };
    } finally {
      client.release();
      await pool.end();
    }
  }

  private async readIndexes(client: PoolClient, collectionName: string): Promise<CollectionIndex[]> {
    const table = await client.query(
      `SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = $1 AND tablename = $2`,
      [NOSQL_SCHEMA, collectionName],
    );
    if (!table.rows.length) throw new NotFoundException(coded('COLLECTION_NOT_FOUND', `Collection "${collectionName}" not found`, { collection: collectionName }));
    const result = await client.query(
      `SELECT i.relname AS name, pg_get_indexdef(ix.indexrelid) AS definition,
              ix.indisunique AS "unique", ix.indisprimary AS "primary"
         FROM pg_catalog.pg_index ix
         JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid
         JOIN pg_catalog.pg_class t ON t.oid = ix.indrelid
         JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = $2
        ORDER BY i.relname`,
      [NOSQL_SCHEMA, collectionName],
    );
    return result.rows.map((r) => ({
      name: r.name,
      definition: r.definition,
      unique: r.unique,
      primary: r.primary,
      removable:
        !r.unique &&
        !r.primary &&
        r.name.startsWith(`idx_${collectionName}_`) &&
        r.name !== collectionGinIndexName(collectionName),
    }));
  }
}

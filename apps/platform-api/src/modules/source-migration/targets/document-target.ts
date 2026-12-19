import { documentLimitViolation, type DocumentLimit } from '../../data-engine/document-validation';
import { collectionEnforcesKeys, findUnsafeKey } from '../../projects/collection-key-policy';
import {
  COLLECTION_TABLE_SCHEMA,
  collectionFieldIndex,
  collectionTableStatements,
  qualifiedCollection,
  type CollectionFieldIndex,
} from '../../projects/collection-ddl';
import { collectionNameClash } from '../../projects/name-clash';

/**
 * The document-family target: the project's collections (`nosql.<name>` in the project database), the store the
 * REST collection API and the SDK read (`db.<name>.findOne / findMany / on`). A migration writes here with the
 * project's own database user, as the dashboard does.
 *
 * Bulk insert (`insertMany`) keeps the document store's limits (1024 KB, nesting depth 8, 1000 array items:
 * data-engine/document-validation.ts) and its key rule (collection-key-policy.ts). A document that breaks one
 * is skipped and reported, never truncated (owner decision 6). Writes are upserts by id, so a re-run updates
 * what an earlier run wrote instead of duplicating it.
 */

/** MIGRATION_INDEX_STATEMENT_TIMEOUT_MS: how long one index build may run (ms); unset or not a positive integer: 10 min. */
export const DEFAULT_INDEX_STATEMENT_TIMEOUT_MS = 10 * 60 * 1000;
export function indexStatementTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(String(env.MIGRATION_INDEX_STATEMENT_TIMEOUT_MS ?? '').trim());
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_INDEX_STATEMENT_TIMEOUT_MS;
}

/** What `ensureIndex` did: made it, refused the paths, or stopped it at the statement timeout. */
export type EnsuredIndex = CollectionFieldIndex | { ok: false; reason: 'timeout' | 'missing'; name: string };

export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>;
}

export interface PoolLike extends Queryable {
  connect(): Promise<Queryable & { release(): void }>;
}

/** Names a collection may have (the same rule as CollectionService) and the identifier length Postgres keeps. */
export const COLLECTION_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
export const MAX_COLLECTION_NAME = 63;

export function isValidCollectionName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= MAX_COLLECTION_NAME && COLLECTION_NAME_RE.test(name);
}

export interface DocumentRecord {
  /** The row id (uuid). A migration derives it from the source's document path, so a re-run hits the same row. */
  id: string;
  /** The document's id at the source, for the report. Never written by this class. */
  sourceId: string;
  data: Record<string, unknown>;
  /** ISO timestamps from the source; now() when absent. */
  createdAt?: string | null;
  updatedAt?: string | null;
}

export type SkipReason = DocumentLimit | 'key' | 'nul' | 'rejected';

export interface SkippedDocument {
  sourceId: string;
  why: SkipReason;
  /** Short English reason, no document content. */
  reason: string;
}

export interface InsertManyResult {
  written: number;
  skipped: SkippedDocument[];
}

export interface InsertManyOptions {
  /** Most rows in one INSERT. */
  maxRows?: number;
  /** Most JSON bytes in one INSERT. */
  maxBytes?: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_MAX_ROWS = 500;
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;

/** True when a string anywhere in the value (keys included) holds the NUL character U+0000 itself. */
export function hasNulCharacter(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (typeof value === 'string') return value.includes('\u0000');
  if (Array.isArray(value)) return value.some((v) => hasNulCharacter(v, depth + 1));
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k.includes('\u0000') || hasNulCharacter(v, depth + 1)) return true;
    }
  }
  return false;
}

/**
 * Errors that say the database cannot be used at all (connection lost, server shutting down, out of resources,
 * a timeout): they stop the run. Node socket errors carry no SQLSTATE and count here too.
 */
export function isDatabaseUnavailable(err: unknown): boolean {
  const code = String((err as { code?: unknown })?.code ?? '');
  if (!/^[0-9A-Z]{5}$/.test(code)) return true;
  return /^(08|53|57|58|XX)/.test(code);
}

/** Errors about the document itself (bad data, a constraint, a limit, a trigger's refusal): skip that document. */
function isDocumentError(err: unknown): boolean {
  const code = String((err as { code?: unknown })?.code ?? '');
  return /^(22|23|54|P0)[0-9A-Z]{3}$/.test(code);
}

/** The verdict on one document before it is written: null when it may go in. */
export function documentWriteProblem(
  data: Record<string, unknown>,
  strictKeys: boolean,
): { why: SkipReason; reason: string } | null {
  const limit = documentLimitViolation(data);
  if (limit) return { why: limit.limit, reason: `Document ${limit.reason}` };
  if (strictKeys && findUnsafeKey(data) !== null) {
    return { why: 'key', reason: 'Document has a field name with "." or a leading "$", which filters cannot reach' };
  }
  // jsonb cannot hold U+0000; Postgres would refuse the whole statement. (The text "\u0000" itself is fine.)
  if (hasNulCharacter(data)) {
    return { why: 'nul', reason: 'Document has text with a NUL character, which the document store cannot hold' };
  }
  return null;
}

export class DocumentTarget {
  private readonly strict = new Map<string, boolean>();

  constructor(private readonly pool: PoolLike) {}

  /**
   * Make sure the collection exists, made exactly as the dashboard makes one. An existing collection is used as
   * it is (re-run). Returns a refusal reason when a table already holds the name.
   */
  async ensureCollection(name: string): Promise<{ created: boolean; clash?: string }> {
    if (!isValidCollectionName(name)) throw new Error(`Invalid collection name: "${name}"`);
    const client = await this.pool.connect();
    try {
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${COLLECTION_TABLE_SCHEMA}`);
      await client.query(`GRANT USAGE ON SCHEMA ${COLLECTION_TABLE_SCHEMA} TO PUBLIC`);
      const exists = await client.query(`SELECT to_regclass($1) AS rel`, [qualifiedCollection(name)]);
      if (exists.rows[0]?.rel) return { created: false };
      const clash = await collectionNameClash(client, name);
      if (clash) return { created: false, clash };
      await client.query('BEGIN');
      try {
        for (const sql of collectionTableStatements(name)) await client.query(sql);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      }
      return { created: true };
    } finally {
      client.release();
    }
  }

  private async strictKeys(name: string): Promise<boolean> {
    if (!this.strict.has(name)) {
      this.strict.set(name, await collectionEnforcesKeys(this.pool, COLLECTION_TABLE_SCHEMA, name));
    }
    return this.strict.get(name)!;
  }

  /**
   * Write many documents into one collection: each is checked against the store's limits first (skipped and
   * reported when it breaks one), the rest go in as multi-row upserts by id. A statement the database refuses
   * is retried one row at a time, so one bad row cannot take its neighbours with it.
   */
  async insertMany(collection: string, docs: readonly DocumentRecord[], opts: InsertManyOptions = {}): Promise<InsertManyResult> {
    if (!isValidCollectionName(collection)) throw new Error(`Invalid collection name: "${collection}"`);
    const maxRows = Math.max(1, opts.maxRows ?? DEFAULT_MAX_ROWS);
    const maxBytes = Math.max(1, opts.maxBytes ?? DEFAULT_MAX_BYTES);
    const strictKeys = await this.strictKeys(collection);

    const skipped: SkippedDocument[] = [];
    // Last one wins for a repeated id: one upsert statement may not touch a row twice.
    const byId = new Map<string, { doc: DocumentRecord; json: string }>();
    for (const doc of docs) {
      if (!UUID_RE.test(doc.id)) throw new Error('Document ids must be uuids');
      const problem = documentWriteProblem(doc.data, strictKeys);
      if (problem) {
        skipped.push({ sourceId: doc.sourceId, ...problem });
        continue;
      }
      byId.delete(doc.id);
      byId.set(doc.id, { doc, json: JSON.stringify(doc.data) });
    }

    let written = 0;
    let chunk: Array<{ doc: DocumentRecord; json: string }> = [];
    let chunkBytes = 0;
    const flush = async () => {
      if (!chunk.length) return;
      const rows = chunk;
      chunk = [];
      chunkBytes = 0;
      try {
        written += await this.upsert(collection, rows);
      } catch (err) {
        // Only a refusal of the data is retried row by row; a database that is gone (or any other failure)
        // stops the write instead of turning every document into a "skipped" entry.
        if (!isDocumentError(err)) throw err;
        for (const row of rows) {
          try {
            written += await this.upsert(collection, [row]);
          } catch (rowErr) {
            if (!isDocumentError(rowErr)) throw rowErr;
            skipped.push({ sourceId: row.doc.sourceId, why: 'rejected', reason: 'Document was refused by the document store' });
          }
        }
      }
    };
    for (const row of byId.values()) {
      if (chunk.length && (chunk.length >= maxRows || chunkBytes + row.json.length > maxBytes)) await flush();
      chunk.push(row);
      chunkBytes += row.json.length;
    }
    await flush();
    return { written, skipped };
  }

  private async upsert(collection: string, rows: Array<{ doc: DocumentRecord; json: string }>): Promise<number> {
    const params: unknown[] = [];
    const groups: string[] = [];
    for (const { doc, json } of rows) {
      params.push(doc.id, json, doc.createdAt ?? null, doc.updatedAt ?? null);
      const n = params.length;
      groups.push(
        `($${n - 3}::uuid, $${n - 2}::jsonb, COALESCE($${n - 1}::timestamptz, now()), COALESCE($${n}::timestamptz, now()))`,
      );
    }
    const res = await this.pool.query(
      `INSERT INTO ${qualifiedCollection(collection)} (id, data, created_at, updated_at) VALUES ${groups.join(', ')}
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      params,
    );
    return res.rowCount ?? rows.length;
  }

  /**
   * A field index on one path, or on several (a compound index), made exactly as the collection API makes one
   * (collection-ddl.ts), so the dashboard lists it. A path the API could not index is returned, not created.
   */
  async ensureIndex(collection: string, paths: readonly string[], opts: { timeoutMs?: number } = {}): Promise<EnsuredIndex> {
    if (!isValidCollectionName(collection)) throw new Error(`Invalid collection name: "${collection}"`);
    const index = collectionFieldIndex(collection, paths);
    if (!index.ok) return index;
    const timeoutMs = Math.max(1, Math.floor(opts.timeoutMs ?? indexStatementTimeoutMs()));
    const client = await this.pool.connect();
    try {
      // Its own limit, longer than the run's 120 s, never none: the project database is shared.
      await client.query(`SET statement_timeout = ${timeoutMs}`);
      try {
        await client.query(index.sql);
      } catch (err: any) {
        if (err?.code === '57014') return { ok: false, reason: 'timeout', name: index.name };
        throw err;
      }
      // IF NOT EXISTS answers success when the name is taken by any index of the schema: the index counts as made
      // only when one of this name exists on this collection.
      const there = await client.query(
        'SELECT 1 FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 AND indexname = $3',
        [COLLECTION_TABLE_SCHEMA, collection, index.name],
      );
      if (!there.rows.length) return { ok: false, reason: 'missing', name: index.name };
    } finally {
      await client.query('RESET statement_timeout').catch(() => undefined);
      client.release();
    }
    return index;
  }

  /** Documents in the collection that carry `field` (what a migration wrote, not what the project added). */
  async countWith(collection: string, field: string): Promise<number> {
    if (!isValidCollectionName(collection)) throw new Error(`Invalid collection name: "${collection}"`);
    const res = await this.pool.query(
      `SELECT COUNT(*)::int AS n FROM ${qualifiedCollection(collection)} WHERE data ? $1`,
      [field],
    );
    return Number(res.rows[0]?.n ?? 0);
  }
}

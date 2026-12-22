/**
 * basefyio Data Engine — Provider Interface
 *
 * This is the contract that every provider (NoSQL store, PostgreSQL) must implement.
 * No vendor-specific types, SDKs, or naming may appear in this file.
 */

import type {
  DocResult,
  IsolationTier,
  JsonObject,
  Page,
  ProviderCapabilities,
  TenantDataPlane,
  WriteOpts,
} from './types';

import type {
  EntityQuery,
  EntityAggregation,
  Filter,
  IndexDef,
  QueryExplainResult,
} from './query';

import type {
  VectorInfo,
  VectorMarker,
  VectorMeta,
  VectorSearchQuery,
  VectorSearchResult,
  VectorSourceQuery,
  VectorSourceRow,
  VectorStats,
  VectorStatsOptions,
  VectorWrite,
  VectorWriteOptions,
  VectorWriteResult,
} from './vector';

// ── Entity Collection ──────────────────────────────────────

/**
 * Operations on a single entity's documents within a project.
 * The _projectId filter is injected server-side — callers cannot omit or override it.
 */
export interface EntityCollection {
  /** Insert a new document. Returns the created document with envelope. */
  insert(doc: JsonObject, opts?: WriteOpts): Promise<DocResult>;

  /** Get a document by _id. Returns null if not found (or soft-deleted). */
  get(id: string): Promise<DocResult | null>;

  /**
   * Partial update — merge fields into existing document.
   * If opts.ifMatch is set, fails with ConcurrencyError if _version doesn't match.
   */
  update(id: string, patch: JsonObject, opts?: WriteOpts): Promise<DocResult>;

  /**
   * Full replacement — replace entire user data, keeping envelope.
   * If opts.ifMatch is set, fails with ConcurrencyError if _version doesn't match.
   */
  replace(id: string, doc: JsonObject, opts?: WriteOpts): Promise<DocResult>;

  /** Soft-delete a document (sets _deletedAt, _status='deleted'). */
  delete(id: string, opts?: WriteOpts): Promise<void>;

  /**
   * Bring a soft-deleted document back (status 'active', _deletedAt cleared,
   * version bumped). DocumentNotFoundError when there is no deleted document
   * with this id. Optional: providers without it answer 501 at the API.
   */
  restore?(id: string, opts?: WriteOpts): Promise<DocResult>;

  /**
   * Remove a document for good (soft-deleted ones included), together with its vector.
   * Pinned to this project and entity. DocumentNotFoundError when no document has this id.
   * Optional: providers without it answer 501 at the API.
   */
  purge?(id: string): Promise<void>;

  /** Query documents with filter, sort, pagination, projection. */
  query(q: EntityQuery): Promise<Page<DocResult>>;

  /** Count documents matching an optional filter. */
  count(filter?: Filter): Promise<number>;

  /** Ensure indexes exist for this entity's collection. Idempotent. */
  ensureIndexes(defs: IndexDef[]): Promise<void>;

  // ── Vectors (optional: providers without them answer 501 at the API) ──
  // Every vector method is pinned to the same project + entity scope as the
  // document methods. A vector write never changes the document's version,
  // event sequence or updatedAt: the vector is not part of the record's ETag.

  /** Store the record's vector (validated, unit normalised). DocumentNotFoundError when no live record has this id. */
  setVector?(id: string, vector: number[], opts?: VectorWriteOptions): Promise<VectorInfo>;

  /** Store up to 100 vectors; ids without a live record are reported as missing. */
  setVectors?(items: VectorWrite[], opts?: VectorWriteOptions): Promise<VectorWriteResult>;

  /** The stored vector, or null when the live record has none. DocumentNotFoundError when there is no live record. */
  getVector?(id: string): Promise<VectorInfo | null>;

  /** Remove the record's vector. Returns false when it had none. DocumentNotFoundError when there is no live record. */
  deleteVector?(id: string): Promise<boolean>;

  /** Remove every vector of this entity (soft-deleted records included). Returns how many records lost one. */
  clearVectors?(): Promise<number>;

  /** Nearest records to a query vector among the entity's live records, after the filter. */
  vectorSearch?(q: VectorSearchQuery): Promise<VectorSearchResult>;

  /** How many live records carry a vector, out of how many (plus pending/failed for a model). */
  vectorStats?(opts?: VectorStatsOptions): Promise<VectorStats>;

  /** What is stored about the record's vector, without reading the vector. DocumentNotFoundError when there is no live record. */
  getVectorMeta?(id: string): Promise<VectorMeta | null>;

  /** Ids, versions, the requested data paths and vector metadata of live records, by ascending id. */
  vectorSources?(q: VectorSourceQuery): Promise<VectorSourceRow[]>;

  /**
   * Record platform bookkeeping on a live record: `empty` also removes its
   * vector (nothing to embed); `failed` keeps whatever vector it had. Returns
   * false when no live record (at `ifVersion`, when set) has this id.
   */
  setVectorMarker?(id: string, marker: Omit<VectorMarker, 'updatedAt'>, opts?: { ifVersion?: number }): Promise<boolean>;
}

// ── Data Engine (top-level interface) ──────────────────────

export interface DataEngine {
  /**
   * Provision data plane for a project.
   * Idempotent — safe to retry on failure.
   */
  provisionTenant(
    projectId: string,
    tier?: IsolationTier,
  ): Promise<TenantDataPlane>;

  /**
   * Deprovision data plane for a project.
   * Soft-deletes documents; actual purge happens after retention window.
   */
  deprovisionTenant(projectId: string): Promise<void>;

  /**
   * Get an EntityCollection handle for a specific entity within a project.
   * The returned collection automatically scopes all operations to the project.
   *
   * @param projectId - The project that owns this data.
   * @param entity - Logical entity name (e.g. "patients", "orders").
   */
  collection(projectId: string, entity: string): EntityCollection;

  /**
   * Move every record of an entity (soft-deleted ones included, vectors with them) to a new entity
   * name inside one project, and return how many records moved. Only the entity key of each record
   * changes: ids, versions, data and vectors stay as they are. Idempotent, so a repeat finishes
   * what an interrupted call left behind. The caller guarantees `to` holds no records.
   */
  renameEntity?(projectId: string, from: string, to: string): Promise<number>;

  /** Report what this provider supports. Callers branch on capabilities, never on provider name. */
  capabilities(): ProviderCapabilities;

  /** Health check — returns true if the backing store is reachable and responsive. */
  ping(): Promise<boolean>;

  /**
   * Execute an aggregation pipeline against an entity.
   * _projectId is injected server-side into the first $match.
   */
  aggregate(
    projectId: string,
    aggregation: EntityAggregation,
  ): Promise<Page<JsonObject>>;

  /**
   * Explain a query or aggregation without executing it.
   * Never exposes provider-specific query text.
   */
  explain(
    projectId: string,
    query: EntityQuery | EntityAggregation,
  ): Promise<QueryExplainResult>;
}

// ── Errors ─────────────────────────────────────────────────

export class DataEngineError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number = 500,
  ) {
    super(message);
    this.name = 'DataEngineError';
  }
}

export class DocumentNotFoundError extends DataEngineError {
  constructor(entity: string, id: string) {
    super(`Document "${id}" not found in entity "${entity}"`, 'DOCUMENT_NOT_FOUND', 404);
    this.name = 'DocumentNotFoundError';
  }
}

export class ConcurrencyError extends DataEngineError {
  constructor(entity: string, id: string, expected: number, actual: number) {
    super(
      `Concurrency conflict on "${entity}/${id}": expected version ${expected}, found ${actual}`,
      'CONCURRENCY_CONFLICT',
      409,
    );
    this.name = 'ConcurrencyError';
  }
}

export class EntityNotFoundError extends DataEngineError {
  constructor(entity: string) {
    super(`Entity "${entity}" is not registered`, 'ENTITY_NOT_FOUND', 404);
    this.name = 'EntityNotFoundError';
  }
}

export class SchemaValidationError extends DataEngineError {
  public readonly errors: Array<{ path: string; message: string }>;

  constructor(errors: Array<{ path: string; message: string }>) {
    super(
      `Validation failed: ${errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`,
      'SCHEMA_VALIDATION_FAILED',
      422,
    );
    this.name = 'SchemaValidationError';
    this.errors = errors;
  }
}

export class TenantNotProvisionedError extends DataEngineError {
  constructor(projectId: string) {
    super(
      `Data plane not provisioned for project "${projectId}"`,
      'TENANT_NOT_PROVISIONED',
      503,
    );
    this.name = 'TenantNotProvisionedError';
  }
}

export class QueryValidationError extends DataEngineError {
  constructor(message: string) {
    super(message, 'QUERY_VALIDATION_FAILED', 400);
    this.name = 'QueryValidationError';
  }
}

export class DocumentTooLargeError extends DataEngineError {
  constructor(sizeKb: number, maxKb: number) {
    super(
      `Document size ${sizeKb}KB exceeds maximum ${maxKb}KB`,
      'DOCUMENT_TOO_LARGE',
      413,
    );
    this.name = 'DocumentTooLargeError';
  }
}

// ── Vector errors ──────────────────────────────────────────

export class VectorNotSupportedError extends DataEngineError {
  constructor() {
    super('This data engine provider does not store vectors', 'VECTOR_NOT_SUPPORTED', 501);
    this.name = 'VectorNotSupportedError';
  }
}

export class VectorDimensionError extends DataEngineError {
  constructor(message: string) {
    super(message, 'VECTOR_DIMENSION_MISMATCH', 400);
    this.name = 'VectorDimensionError';
  }
}

export class VectorInvalidError extends DataEngineError {
  constructor(message: string) {
    super(message, 'VECTOR_INVALID', 400);
    this.name = 'VectorInvalidError';
  }
}

export class VectorScanLimitError extends DataEngineError {
  constructor(public readonly candidates: number, public readonly maxScan: number) {
    super(
      `The search would compare more than ${maxScan} vectors. Narrow it with a filter so that at most ${maxScan} records are candidates.`,
      'VECTOR_SCAN_LIMIT',
      422,
    );
    this.name = 'VectorScanLimitError';
  }
}

export class VectorSearchBusyError extends DataEngineError {
  constructor() {
    super('Too many vector searches are running right now. Retry shortly.', 'VECTOR_SEARCH_BUSY', 429);
    this.name = 'VectorSearchBusyError';
  }
}

export class VectorSearchTimeoutError extends DataEngineError {
  constructor(timeoutMs: number) {
    super(
      `The vector search did not finish within ${timeoutMs} ms. Narrow it with a filter.`,
      'VECTOR_SEARCH_TIMEOUT',
      503,
    );
    this.name = 'VectorSearchTimeoutError';
  }
}

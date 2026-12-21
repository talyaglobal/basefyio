import type { SafeDialer, SourceTls } from './net/safe-dial';
import type { NotMigratedEntry } from './progress';

/**
 * The contract every migration source implements (plan: migration-sources, section 1, and the owner addition of
 * 2026-12-18). Stage 0 defines it; no source implements it yet and no route exposes it. The Supabase import keeps
 * its own job and routes and calls the shared pieces (job, reconciliation, schema apply) directly.
 *
 * Everything a session returns before the copy (summary, catalog, proposal) is plain JSON: it is shown in the
 * panel, stored with the job, and approved by the user, so it must survive a round trip through the queue.
 */

/** Sources in the plan. Supabase is listed so its job can report through the same types. */
export type MigrationSourceKind =
  | 'supabase'
  | 'postgres'
  | 'mysql'
  | 'mssql'
  | 'pocketbase'
  | 'appwrite'
  | 'mongodb'
  | 'couchbase'
  | 'firestore'
  | 'firebase-auth'
  | 'firebase-storage';

/** Where a source's data lands: a PostgreSQL schema, or the project's document collections. */
export type MigrationTarget = 'RELATIONAL' | 'NOSQL';

/** Sources whose data is documents; a copy from these needs an approved proposal first (owner addition). */
export const DOCUMENT_SOURCE_KINDS: ReadonlySet<MigrationSourceKind> = new Set(['mongodb', 'couchbase', 'firestore']);

/** Fixed, user-facing failure codes. Server text never reaches the user (plan, section 3, Credentials). */
export type SourceErrorCode = 'unreachable' | 'tls_failed' | 'auth_failed' | 'not_supported' | 'timeout' | 'not_allowed';

export class SourceError extends Error {
  constructor(
    readonly code: SourceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SourceError';
  }
}

/** Connection settings every network source shares. Credentials live only in memory, never in these logs. */
export interface SourceEndpoint {
  host: string;
  port: number;
  tls?: SourceTls;
}

export interface SourceSummary {
  /** Server product and version as reported ("PostgreSQL 16.4", "MongoDB 7.0.2"). */
  version: string;
  /** Estimated size in bytes, or null when the source cannot say. */
  bytes: number | null;
  counts: {
    /** Tables or collections. */
    units: number;
    /** Estimated rows or documents. */
    rows: number | null;
    users?: number | null;
    files?: number | null;
  };
  /** The login can write to the source: shown as a warning, never a refusal (owner decision 5). */
  canWrite: boolean;
}

/** One table or collection at the source. */
export interface SourceUnit {
  /** Stable id used by rows()/count() ("public.orders", "shop.orders", "users/{uid}/posts"). */
  name: string;
  /** Schema, database, bucket/scope or parent path, when the source has one. */
  namespace?: string;
  kind: 'table' | 'view' | 'collection' | 'subcollection';
  estimatedRows: number | null;
  estimatedBytes: number | null;
}

export interface SourceCatalog {
  units: SourceUnit[];
  /** What the source holds that will not be brought, known before the copy. */
  notMigrated: NotMigratedEntry[];
}

/** One DDL statement for a relational target, in apply order. `deferred` ones run after the data. */
export interface SchemaStatement {
  sql: string;
  deferred?: boolean;
}

/** Opaque resume position within a unit (last key read). JSON-safe so it can be stored on the job. */
export type Cursor = string | number | Record<string, unknown> | Array<string | number>;

export interface Batch {
  unit: string;
  /** Rows as column → value, or documents as plain JSON. */
  records: Array<Record<string, unknown>>;
  /** Position after the last record, for resume. */
  cursor: Cursor;
  bytes: number;
}

export interface SourceCount {
  count: number | null;
  method: 'exact' | 'estimated' | 'unavailable';
}

export interface SourceUser {
  id: string;
  email?: string | null;
  phone?: string | null;
  emailVerified?: boolean;
  disabled?: boolean;
  createdAt?: string | null;
  metadata?: Record<string, unknown>;
  /** A password hash this platform can verify at first sign-in, if the source gave one. */
  passwordHash?: { algorithm: string; hash: string; params?: Record<string, unknown> };
}

export interface SourceFile {
  bucket: string;
  path: string;
  size: number | null;
  contentType?: string | null;
  open(): Promise<NodeJS.ReadableStream>;
}

// ── Proposal (owner addition 2026-12-18) ─────────────────────────────────────

/** Field type inferred from a sample of documents. */
export type ProposedFieldType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'timestamp'
  | 'binary'
  | 'reference'
  | 'geopoint'
  | 'object'
  | 'array'
  | 'null'
  | 'mixed';

export interface ProposedField {
  /** Dotted path from the document root ("address.city", "items[]"). */
  path: string;
  types: ProposedFieldType[];
  /** Share of sampled documents that carry the field, 0..1. */
  presence: number;
  /** For references: the unit they point at, when it could be inferred. */
  references?: string;
}

/** How one source unit maps to the target. */
export interface ProposedUnitMapping {
  source: string;
  /** 'collection': kept as documents; 'table': flattened to columns; 'child-table': an array or nested object split out. */
  as: 'collection' | 'table' | 'child-table';
  /** Target collection or table name (user-editable). */
  target: string;
  /** For child tables: the parent unit and the path it was split from. */
  parent?: { unit: string; path: string };
  fields: ProposedField[];
  /** The user unticked it in the panel. */
  skip?: boolean;
}

/**
 * What a document migration will do, shown and edited in the source/target panes and approved before any copy.
 * Serializable as is: it is stored with the job, and the run follows the approved copy, not a recomputed one.
 */
export interface MigrationProposal {
  version: 1;
  source: MigrationSourceKind;
  target: MigrationTarget;
  /** How many documents were read to infer the shapes, per unit. */
  sampled: Record<string, number>;
  units: ProposedUnitMapping[];
  notMigrated: NotMigratedEntry[];
  estimate: { bytes: number | null; rows: number | null; seconds: number | null };
  createdAt: string;
  /** Plain-English remarks shown with the proposal (how it was sampled, what the run adds). */
  notes?: string[];
}

export interface ProposeOptions {
  /** Documents sampled per unit. */
  sampleSize?: number;
  /** Prefer documents as they are, or a relational mapping with child tables. */
  shape?: 'documents' | 'relational';
  /** Units to look at (default: all from introspect()). */
  units?: string[];
}

/** A live, read-only connection to one source, opened by `MigrationSource.open`. */
export interface SourceSession {
  summary(): Promise<SourceSummary>;
  introspect(): Promise<SourceCatalog>;
  /**
   * Sample the source and propose a target mapping (document sources). The run starts only after the user has
   * approved a proposal; sources without the step leave it out.
   */
  propose?(options?: ProposeOptions): Promise<MigrationProposal>;
  schema?(): AsyncIterable<SchemaStatement>;
  rows(unit: string, after?: Cursor): AsyncIterable<Batch>;
  count(unit: string): Promise<SourceCount>;
  users?(): AsyncIterable<SourceUser>;
  files?(): AsyncIterable<SourceFile>;
  close(): Promise<void>;
}

/** A source kind. `open` receives the only dialer it may use. */
export interface MigrationSource<C> {
  readonly kind: MigrationSourceKind;
  readonly target: MigrationTarget;
  /** True when the run must wait for an approved `MigrationProposal`. */
  readonly requiresProposal: boolean;
  open(creds: C, dial: SafeDialer): Promise<SourceSession>;
}

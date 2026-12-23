import { BSON, type Document } from 'mongodb';
import { SourceError, type SourceErrorCode } from '../../source';
import type { MongoCredentials } from './mongodb-credentials';
import type { FindOptions } from './mongodb-source';

/**
 * The MongoDB driver buffers a whole reply before it reads it, however long the server says it is
 * (node_modules/mongodb/lib/cmap/connection.js, SizedMessageTransform), so a hostile server can make the process
 * that runs the driver hold gigabytes, before sign-in. Every MongoDB session therefore runs its driver in a child
 * process (mongodb-child.ts) that the parent watches (mongodb-child-session.ts): above
 * MIGRATION_MONGODB_CHILD_MAX_RSS_MB the child is killed and the session fails with SOURCE_SENT_TOO_MUCH.
 *
 * The child is a MongoReader over IPC: the parent asks for one thing at a time (a command, a listing, one page of
 * documents) and the child answers it, so the child never reads ahead of what the parent has taken (backpressure).
 * Documents travel as BSON bytes, decoded in the parent with the options the driver uses.
 */

export const SOURCE_SENT_TOO_MUCH = 'The source sent more data than allowed, so the connection to it was closed.';

/** MIGRATION_MONGODB_CHILD_MAX_RSS_MB: the child's memory ceiling (resident set), default 768 MB, at least 64. */
export function childMaxRssBytes(env: Record<string, string | undefined> = process.env): number {
  const n = Number.parseInt(String(env.MIGRATION_MONGODB_CHILD_MAX_RSS_MB ?? ''), 10);
  const mb = Number.isFinite(n) && n >= 64 ? n : 768;
  return mb * 1024 * 1024;
}

/** Exit code of a child that stopped itself at the memory ceiling. */
export const CHILD_OVER_LIMIT_EXIT = 86;

/** The variables the child may see: no database, Redis, Stripe, Keycloak or encryption values. */
const CHILD_ENV_KEYS = ['PATH', 'NODE_ENV', 'TZ', 'MIGRATION_DENY_CIDRS', 'MIGRATION_DNS_SERVERS', 'MIGRATION_SAFE_DIAL'];

export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const k of CHILD_ENV_KEYS) if (env[k] !== undefined) out[k] = env[k];
  return out;
}

/** What the child needs besides the credentials: plain values only. */
export interface ChildOpenConfig {
  plainForTests?: boolean;
  connectTimeoutMs?: number;
  serverSelectionTimeoutMs?: number;
  maxRssBytes: number;
}

export type ChildOp =
  | { op: 'command'; cmd: Record<string, unknown> }
  | { op: 'listCollections' }
  | { op: 'listDatabases' }
  | { op: 'listIndexes'; collection: string }
  | { op: 'estimatedCount'; collection: string }
  | { op: 'find'; collection: string; filter: Uint8Array; opts: FindOptions };

export type ParentMessage =
  | { t: 'open'; id: number; creds: MongoCredentials; config: ChildOpenConfig }
  | ({ t: 'call'; id: number } & ChildOp)
  | { t: 'close'; id: number };

export interface ChildFailure {
  code: SourceErrorCode;
  message: string;
  reason?: string;
  /** The driver's text, already scrubbed of the password; for our log only. */
  detail?: string;
}

export type ChildMessage =
  | { t: 'ready' }
  | { t: 'opened'; id: number; database: string; member: string; hello: Uint8Array }
  | { t: 'ok'; id: number; value?: Uint8Array; docs?: Uint8Array[]; sizes?: number[] }
  | { t: 'err'; id: number; error: ChildFailure }
  | { t: 'log'; text: string };

/** BSON options matching the driver's read options (mongodb-source.ts, mongoClientOptions). */
const DESERIALIZE = { useBigInt64: true, bsonRegExp: true, promoteBuffers: false, validation: { utf8: false as const } };

export function encodeValue(value: unknown): Uint8Array {
  return BSON.serialize({ v: value as Document });
}

export function decodeValue<T>(bytes: Uint8Array): T {
  return BSON.deserialize(bytes, DESERIALIZE).v as T;
}

export function encodeDocument(doc: Document): Uint8Array {
  return BSON.serialize(doc);
}

export function decodeDocument(bytes: Uint8Array): Document {
  return BSON.deserialize(bytes, DESERIALIZE);
}

/** The error a session fails with when the watchdog stopped its child. */
export function overLimitError(): SourceError {
  const err = new SourceError('not_supported', SOURCE_SENT_TOO_MUCH);
  (err as { reason?: string }).reason = 'over-memory-limit';
  return err;
}

export function isOverLimit(err: unknown): boolean {
  return (err as { reason?: unknown } | null)?.reason === 'over-memory-limit';
}

/** A child failure as the SourceError it stands for; the detail goes to `cause` for the log. */
export function fromChildFailure(f: ChildFailure): SourceError {
  const err = new SourceError(f.code, f.message);
  if (f.reason) (err as { reason?: string }).reason = f.reason;
  if (f.detail) (err as { cause?: unknown }).cause = new Error(f.detail);
  return err;
}

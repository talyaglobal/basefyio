/**
 * Types and small helpers for the SQL editor's history, saved queries and cancel
 * (#41), and for the read-only Database tabs. Kept apart from the component so
 * they can be tested without rendering it.
 */

export interface SqlHistoryEntry {
  id: string;
  query: string;
  rowCount: number | null;
  duration: number | null;
  error: string | null;
  createdAt: string;
}

export interface SqlSavedQuery {
  id: string;
  projectId: string;
  createdBy: string;
  name: string;
  query: string;
  createdAt: string;
  updatedAt: string;
}

export interface DbSchemaInfo {
  name: string;
  owner: string;
  tables: number;
  views: number;
  functions: number;
  canUse: boolean;
  comment: string | null;
}

export interface DbEnumInfo {
  schema: string;
  name: string;
  values: string[];
  comment: string | null;
}

export interface DbColumnInfo {
  schema: string;
  table: string;
  tableType: string;
  name: string;
  position: number;
  type: string;
  nullable: boolean;
  default: string | null;
  isPrimaryKey: boolean;
  comment: string | null;
}

export interface DbRoleInfo {
  name: string;
  isProjectOwner: boolean;
  isExtraRole: boolean;
  canLogin: boolean;
  isSuperuser: boolean;
  canCreateRole: boolean;
  canCreateDb: boolean;
  bypassRls: boolean;
  inherit: boolean;
  connectionLimit: number;
  memberOf: string[];
}

/** An API from before cancel existed refuses the `runId` field (forbidNonWhitelisted). */
export function isUnknownRunIdError(err: unknown): boolean {
  const e = err as { status?: number; message?: unknown } | null;
  if (!e || e.status !== 400) return false;
  return /runId should not exist/.test(String(e.message ?? ''));
}

/** A random id for one run; crypto.randomUUID where the browser has it. */
export function newRunId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const hex = (n: number) =>
    Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${hex(8)}-${hex(4)}-4${hex(3)}-${'89ab'[Math.floor(Math.random() * 4)]}${hex(3)}-${hex(12)}`;
}

/** Was this failure a run the user cancelled? */
export function isCancelledRunError(err: unknown): boolean {
  const d = (err as { details?: { cancelled?: unknown } } | null)?.details;
  return !!d && d.cancelled === true;
}

/**
 * History entries with a run of the same query repeated back to back folded
 * into the newest one, so pressing Run five times leaves one line.
 */
export function collapseHistory(entries: SqlHistoryEntry[]): SqlHistoryEntry[] {
  const out: SqlHistoryEntry[] = [];
  for (const e of entries) {
    const prev = out[out.length - 1];
    if (prev && prev.query.trim() === e.query.trim()) continue;
    out.push(e);
  }
  return out;
}

/** One line of a query for a list: whitespace folded, at most `max` characters. */
export function queryPreview(query: string, max = 120): string {
  const one = query.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** The prompt the SQL editor's "Ask AI" sends to the assistant panel. */
export function buildSqlAssistPrompt(sql: string, error: string | null): string {
  const q = sql.trim();
  if (error && error.trim()) {
    return (
      `[basefyio — SQL editor]\n` +
      `This query failed in the SQL editor.\n\n` +
      `--- SQL ---\n${q}\n\n` +
      `--- Error ---\n${error.trim()}\n\n` +
      `Explain the cause using my project schema and reply with the corrected PostgreSQL in a single sql block.`
    );
  }
  return (
    `[basefyio — SQL editor]\n` +
    `Explain what this query does, point out anything that could be slow or wrong for my project schema, ` +
    `and suggest an improved version in a single sql block if there is one.\n\n` +
    `--- SQL ---\n${q}`
  );
}

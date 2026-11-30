import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import type { PoolClient, QueryConfig } from 'pg';
import { ProjectDatabaseService } from '../projects/project-database.service';
import { findForbiddenSqlPattern } from '../sql/sql-guard';
import { splitStatements, tokenize } from '../sql/sql-lexer';

/**
 * Checks SQL the assistant proposes before the person can run it (#159, #160).
 *
 * Nothing it checks is executed, and nothing can persist:
 *
 *  - The guard runs first, with the same owner role the SQL editor uses. What
 *    the guard refuses is reported as refused and never reaches the database.
 *  - Reads and data changes (SELECT, WITH, VALUES, TABLE, INSERT, UPDATE,
 *    DELETE, MERGE) are sent as `EXPLAIN <statement>`. Plain EXPLAIN plans a
 *    statement without running it, which resolves every table, column, type
 *    and function the statement names.
 *  - Schema changes (CREATE, ALTER, DROP, GRANT, …) cannot be EXPLAINed. They
 *    are sent as they are inside the READ ONLY transaction: Postgres parses the
 *    statement, then refuses to run it because the transaction is read-only
 *    (SQLSTATE 25006). A syntax error surfaces at the parse, before that
 *    refusal, so the refusal itself is the proof the syntax is valid. Names in
 *    a schema change are resolved only when it really runs.
 *  - Anything else (DO, CALL, transaction control, SET, COPY, VACUUM,
 *    EXPLAIN ANALYZE, …) is not sent at all and is reported as not checked.
 *
 * Every statement goes over the extended protocol, which carries exactly one
 * statement, so a second statement cannot ride along with the first. The
 * transaction is BEGIN READ ONLY with short statement and lock timeouts and is
 * always rolled back; each statement sits in its own savepoint so one failure
 * does not mask the next.
 */

export type ValidationStatus = 'valid' | 'invalid' | 'unchecked';

export interface StatementValidation {
  index: number;
  /** First keyword of the statement, upper case. */
  command: string;
  status: ValidationStatus;
  /** How it was checked: planned, syntax only, or not at all. */
  method: 'explain' | 'syntax' | 'none';
  message?: string;
  code?: string;
  hint?: string;
  /** 1-based line and column in the submitted SQL, when Postgres gave a position. */
  line?: number;
  column?: number;
}

export interface SqlValidationResult {
  status: ValidationStatus;
  /** One sentence for the SQL block. */
  message: string;
  statements: StatementValidation[];
}

export type CheckMethod = 'explain' | 'as-is' | 'syntax' | 'skip' | 'reject';

export interface PlannedStatement {
  index: number;
  text: string;
  start: number;
  command: string;
  method: CheckMethod;
  reason?: string;
}

export const MAX_VALIDATE_CHARS = 20_000;
export const MAX_VALIDATE_STATEMENTS = 20;
const STATEMENT_TIMEOUT_MS = 2_000;
const LOCK_TIMEOUT_MS = 500;
const CACHE_MS = 30_000;
const CACHE_MAX = 500;

/** Postgres plans these with EXPLAIN without running them. */
const EXPLAINABLE = new Set(['SELECT', 'WITH', 'VALUES', 'TABLE', 'INSERT', 'UPDATE', 'DELETE', 'MERGE']);
/**
 * Postgres refuses each of these in a READ ONLY transaction before it runs,
 * after the statement has been parsed.
 */
const SYNTAX_ONLY = new Set(['CREATE', 'ALTER', 'DROP', 'GRANT', 'REVOKE', 'COMMENT', 'TRUNCATE', 'REFRESH']);

/**
 * Every word a PostgreSQL statement can start with. A statement that starts
 * with anything else is a syntax error, reported without sending it.
 */
const PG_COMMANDS = new Set([
  'ABORT', 'ALTER', 'ANALYZE', 'ANALYSE', 'BEGIN', 'CALL', 'CHECKPOINT', 'CLOSE', 'CLUSTER', 'COMMENT',
  'COMMIT', 'COPY', 'CREATE', 'DEALLOCATE', 'DECLARE', 'DELETE', 'DISCARD', 'DO', 'DROP', 'END', 'EXECUTE',
  'EXPLAIN', 'FETCH', 'GRANT', 'IMPORT', 'INSERT', 'LISTEN', 'LOAD', 'LOCK', 'MERGE', 'MOVE', 'NOTIFY',
  'PREPARE', 'REASSIGN', 'REFRESH', 'REINDEX', 'RELEASE', 'RESET', 'REVOKE', 'ROLLBACK', 'SAVEPOINT',
  'SECURITY', 'SELECT', 'SET', 'SHOW', 'START', 'TABLE', 'TRUNCATE', 'UNLISTEN', 'UPDATE', 'VACUUM',
  'VALUES', 'WITH',
]);

const PG_READ_ONLY_TRANSACTION = '25006';
const PG_QUERY_CANCELED = '57014';
const PG_LOCK_NOT_AVAILABLE = '55P03';
/** "No such object" errors: expected when an earlier statement creates the object. */
const PG_UNDEFINED_OBJECT = new Set(['42P01', '42703', '42704', '42883', '3F000', '42P02']);

/** Decide, without the database, how each statement of `sql` would be checked. */
export function planValidation(sql: string): PlannedStatement[] {
  const statements = splitStatements(sql, tokenize(sql));
  return statements.map((st, index) => {
    const first = st.tokens.find((t) => !(t.type === 'punct' && t.value === '('));
    const command = first?.type === 'word' ? first.upper : first?.value ?? '';
    const base = { index, text: st.text, start: st.start, command };
    // "EXPLAIN (" would read the statement's parenthesis as EXPLAIN's options.
    if (st.tokens[0]?.type === 'punct' && st.tokens[0].value === '(') {
      return { ...base, method: 'skip' as const, reason: 'A statement in parentheses is checked when it runs.' };
    }
    if (EXPLAINABLE.has(command)) return { ...base, method: 'explain' as const };
    if (command === 'EXPLAIN') {
      // EXPLAIN ANALYZE runs the statement it explains.
      const analyzes = st.tokens.some((t) => t.type === 'word' && (t.upper === 'ANALYZE' || t.upper === 'ANALYSE'));
      return analyzes
        ? { ...base, method: 'skip' as const, reason: 'EXPLAIN ANALYZE runs its statement, so it is checked only when it runs.' }
        : { ...base, method: 'as-is' as const };
    }
    if (SYNTAX_ONLY.has(command)) return { ...base, method: 'syntax' as const };
    if (!PG_COMMANDS.has(command)) {
      return { ...base, method: 'reject' as const, reason: `syntax error at or near "${first?.value ?? ''}"` };
    }
    return {
      ...base,
      method: 'skip' as const,
      reason: `${command || 'This'} statements are not checked before they run.`,
    };
  });
}

/** Did any of these statements create or change schema objects? */
export function containsSchemaChange(sql: string | undefined): boolean {
  if (!sql?.trim()) return false;
  try {
    return planValidation(sql).some((p) => p.method === 'syntax');
  } catch {
    return false;
  }
}

/** Line and column in `sql` of a 1-based `position` into `sent`, which held the statement after `prefixLen` characters. */
function locate(sql: string, stmtStart: number, prefixLen: number, position: unknown) {
  const raw = Number(position);
  if (!Number.isFinite(raw)) return {};
  const abs = raw - prefixLen + stmtStart; // 1-based offset into sql
  if (abs < 1 || abs > sql.length + 1) return {};
  const lines = sql.slice(0, abs - 1).split('\n');
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

function summarize(statements: StatementValidation[]): SqlValidationResult {
  const invalid = statements.find((s) => s.status === 'invalid');
  if (invalid) {
    const where = invalid.line ? ` (line ${invalid.line})` : '';
    const which = statements.length > 1 ? `Statement ${invalid.index + 1}${where}: ` : where ? `Line ${invalid.line}: ` : '';
    return { status: 'invalid', message: `${which}${invalid.message ?? 'invalid SQL'}`, statements };
  }
  const unchecked = statements.filter((s) => s.status === 'unchecked');
  if (!statements.length) return { status: 'unchecked', message: 'No SQL statement to check.', statements };
  if (unchecked.length === statements.length) {
    return { status: 'unchecked', message: unchecked[0].message ?? 'Not checked.', statements };
  }
  if (unchecked.length) {
    return {
      status: 'unchecked',
      message: `${statements.length - unchecked.length} of ${statements.length} statements checked; ${unchecked[0].message ?? 'the rest are checked when they run.'}`,
      statements,
    };
  }
  const syntaxOnly = statements.some((s) => s.method === 'syntax');
  return {
    status: 'valid',
    message: syntaxOnly
      ? 'Syntax is valid. Schema changes are checked against the database when they run.'
      : 'Valid: the database accepted this SQL without running it.',
    statements,
  };
}

/**
 * Check `plan` on `client`. Exported for tests; the service wraps it with the
 * connection, the guard and the cache.
 */
export async function runValidation(
  client: PoolClient,
  sql: string,
  plan: PlannedStatement[],
  opts: { afterSchemaChange?: boolean } = {},
): Promise<StatementValidation[]> {
  const out: StatementValidation[] = [];
  await client.query('BEGIN READ ONLY');
  try {
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    await client.query(`SET LOCAL lock_timeout = ${LOCK_TIMEOUT_MS}`);
    let schemaChangedBefore = !!opts.afterSchemaChange;
    for (const p of plan) {
      const base = { index: p.index, command: p.command };
      if (p.method === 'skip') {
        out.push({ ...base, status: 'unchecked', method: 'none', message: p.reason });
        continue;
      }
      if (p.method === 'reject') {
        out.push({ ...base, status: 'invalid', method: 'syntax', code: '42601', message: p.reason, ...locate(sql, p.start, 0, 1) });
        continue;
      }
      const prefix = p.method === 'explain' ? 'EXPLAIN ' : '';
      const config = { text: prefix + p.text, queryMode: 'extended' } as QueryConfig;
      await client.query('SAVEPOINT bf_ai_check');
      try {
        await client.query(config);
        out.push({
          ...base,
          status: 'valid',
          method: p.method === 'syntax' ? 'syntax' : 'explain',
        });
      } catch (err: any) {
        const code: string | undefined = err?.code;
        if (p.method === 'syntax' && code === PG_READ_ONLY_TRANSACTION) {
          // Parsed, then refused because nothing may be written: the syntax holds.
          out.push({ ...base, status: 'valid', method: 'syntax' });
        } else if (code === PG_QUERY_CANCELED || code === PG_LOCK_NOT_AVAILABLE) {
          out.push({ ...base, status: 'unchecked', method: 'none', message: 'The check timed out; it is checked when it runs.' });
        } else if (code && PG_UNDEFINED_OBJECT.has(code) && schemaChangedBefore) {
          out.push({
            ...base,
            status: 'unchecked',
            method: 'none',
            message: 'It uses an object an earlier statement creates, so it is checked when it runs.',
          });
        } else if (code === PG_READ_ONLY_TRANSACTION) {
          // A plain EXPLAIN never writes; a function it folds at plan time tried to.
          out.push({ ...base, status: 'unchecked', method: 'none', message: 'It calls a function that writes; it is checked when it runs.' });
        } else {
          out.push({
            ...base,
            status: 'invalid',
            method: p.method === 'syntax' ? 'syntax' : 'explain',
            message: String(err?.message ?? 'invalid SQL'),
            ...(code ? { code } : {}),
            ...(err?.hint ? { hint: String(err.hint) } : {}),
            ...locate(sql, p.start, prefix.length, err?.position),
          });
        }
      } finally {
        await client.query('ROLLBACK TO SAVEPOINT bf_ai_check');
      }
      if (p.method === 'syntax') schemaChangedBefore = true;
    }
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
  }
  return out;
}

@Injectable()
export class AiSqlValidatorService {
  private readonly logger = new Logger(AiSqlValidatorService.name);
  private readonly cache = new Map<string, { at: number; value: SqlValidationResult }>();

  constructor(private readonly db: ProjectDatabaseService) {}

  /**
   * @param precedingSql SQL blocks shown before this one in the same answer.
   *   Never sent to the database; it only tells whether a missing table may be
   *   one an earlier block creates.
   */
  async validate(
    projectId: string,
    userId: string,
    sql: string,
    precedingSql?: string,
  ): Promise<SqlValidationResult> {
    const text = String(sql ?? '');
    if (!text.trim()) return summarize([]);
    if (text.length > MAX_VALIDATE_CHARS) {
      return { status: 'unchecked', message: 'This SQL is too long to check here; it is checked when it runs.', statements: [] };
    }

    // The same guard, with the same role, as the SQL editor that would run it.
    const forbidden = findForbiddenSqlPattern(text, 'owner');
    if (forbidden) {
      return {
        status: 'invalid',
        message: `Forbidden SQL operation: ${forbidden}. The SQL editor refuses it as well.`,
        statements: [],
      };
    }

    let plan: PlannedStatement[];
    try {
      plan = planValidation(text);
    } catch {
      return { status: 'unchecked', message: 'This SQL could not be split into statements to check it.', statements: [] };
    }
    if (plan.length > MAX_VALIDATE_STATEMENTS) {
      return { status: 'unchecked', message: `More than ${MAX_VALIDATE_STATEMENTS} statements; they are checked when they run.`, statements: [] };
    }

    const afterSchemaChange = containsSchemaChange(precedingSql);
    const key = createHash('sha1').update(`${projectId}\0${userId}\0${afterSchemaChange}\0${text}`).digest('hex');
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

    let value: SqlValidationResult;
    try {
      const statements = await this.db.withProjectDb(projectId, userId, (client) =>
        runValidation(client, text, plan, { afterSchemaChange }),
      );
      value = summarize(statements);
    } catch (err: any) {
      this.logger.warn(`SQL check for the assistant failed on project ${projectId}: ${err?.message ?? err}`);
      return { status: 'unchecked', message: 'Could not reach the project database to check this SQL.', statements: [] };
    }
    if (this.cache.size >= CACHE_MAX) {
      const now = Date.now();
      for (const [k, v] of this.cache) if (now - v.at >= CACHE_MS) this.cache.delete(k);
      if (this.cache.size >= CACHE_MAX) this.cache.clear();
    }
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }
}

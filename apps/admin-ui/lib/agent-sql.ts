/**
 * AI Agent mode safety helpers (feedback #157, #158). Pure functions.
 *
 * Agent mode runs a statement on its own only when it is a read, and then over the
 * server's read-only path (a READ ONLY transaction that is rolled back), so a
 * misclassified statement still cannot change anything. Everything else waits for
 * the user's approval.
 */

// Written out instead of Translator<...>: platform-api's specs import this file, and they have neither the
// '@/' alias of the dashboard nor next-intl. The dashboard's own `t` of the namespace fits this shape.
type OutcomeTexts = (key: 'sentence' | 'none' | AgentStepStatus, values?: Record<string, string | number>) => string;
type ConfirmTexts = (
  key: 'destructiveTitle' | 'changeTitle' | 'destructive' | 'change' | 'run' | 'readThatWrites',
  values?: Record<string, string | number>,
) => string;

export type AgentStepStatus = 'ran' | 'failed' | 'pending' | 'skipped' | 'cancelled';

export interface AgentStepLike {
  sql: string;
  status?: AgentStepStatus;
  /** Legacy steps (before statuses) carry only `error`. */
  error?: string;
}

/** The SQL with comments and quoted text blanked out, so keywords inside them are not read. */
function stripCommentsAndLiterals(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ')
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "''")
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""');
}

const READ_START = /^(SELECT|WITH|VALUES|TABLE|EXPLAIN)\b/i;
const WRITE_WORD =
  /\b(INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|COPY|CALL|DO|LOCK|VACUUM|REINDEX|CLUSTER|REFRESH|COMMENT|SECURITY|ANALYZE|INTO)\b/i;

/**
 * True for one read statement (SELECT, WITH, VALUES, TABLE, EXPLAIN) that names no
 * write. Errs towards "not a read": a false "not a read" only asks for approval.
 */
export function isReadStatement(sql: string): boolean {
  const body = stripCommentsAndLiterals(sql).trim().replace(/;\s*$/, '');
  if (!body || body.includes(';')) return false;
  if (!READ_START.test(body)) return false;
  return !WRITE_WORD.test(body);
}

/**
 * A policy that lets anyone write: `USING (true)` / `WITH CHECK (true)` on
 * INSERT, UPDATE, DELETE or ALL. Shown as a warning before the user approves.
 */
export function grantsPublicWrite(sql: string): boolean {
  const body = stripCommentsAndLiterals(sql).replace(/\s+/g, ' ');
  if (!/\bCREATE POLICY\b|\bALTER POLICY\b/i.test(body)) return false;
  const forClause = /\bFOR (ALL|INSERT|UPDATE|DELETE)\b/i.exec(body);
  const isSelectOnly = /\bFOR SELECT\b/i.test(body);
  // A policy with no FOR clause applies to ALL commands.
  if (isSelectOnly && !forClause) return false;
  return /\b(USING|WITH CHECK) \( ?true ?\)/i.test(body);
}

/** Counts by outcome, for a status line that does not depend on the model's wording. */
export function stepCounts(steps: AgentStepLike[]): Record<AgentStepStatus, number> {
  const out: Record<AgentStepStatus, number> = { ran: 0, failed: 0, pending: 0, skipped: 0, cancelled: 0 };
  for (const s of steps) out[s.status ?? (s.error ? 'failed' : 'ran')]++;
  return out;
}

/**
 * The facts the summarizing model must not contradict, as plain sentences. Placed
 * before the results it reads; English, like the rest of that prompt.
 */
export function outcomeSentence(steps: AgentStepLike[]): string {
  const c = stepCounts(steps);
  const parts: string[] = [];
  if (c.ran) parts.push(`${c.ran} succeeded`);
  if (c.failed) parts.push(`${c.failed} failed and changed nothing`);
  if (c.skipped) parts.push(`${c.skipped} not run because an earlier statement failed`);
  if (c.cancelled) parts.push(`${c.cancelled} cancelled by the user`);
  if (c.pending) parts.push(`${c.pending} waiting for approval`);
  const total = steps.length;
  return `${total} ${total === 1 ? 'statement' : 'statements'}: ${parts.join(', ') || 'none run'}.`;
}

/** The same facts for the person, in the language of the interface. */
export function outcomeText(steps: AgentStepLike[], t: OutcomeTexts): string {
  const counts = stepCounts(steps);
  const order = ['ran', 'failed', 'skipped', 'cancelled', 'pending'] as const;
  const parts = order.filter((status) => counts[status]).map((status) => t(status, { count: String(counts[status]) }));
  return t('sentence', { total: steps.length, parts: parts.join(', ') || t('none') });
}

const DESTRUCTIVE_WORD = /\b(DROP|TRUNCATE|DELETE)\b/i;

export interface RunConfirmation {
  title: string;
  description: string;
  confirmText: string;
  destructive: boolean;
}

/**
 * The question asked before a Run button in the AI panel runs SQL (#161 stage 5).
 * Null for one read statement: it runs at once. Anything else (writes, schema
 * changes, several statements) is confirmed first. DROP DATABASE and DROP ROLE
 * stay refused by the server whatever is confirmed here.
 */
export function sqlRunConfirmation(sql: string, t: ConfirmTexts): RunConfirmation | null {
  if (isReadStatement(sql)) return null;
  const destructive = DESTRUCTIVE_WORD.test(stripCommentsAndLiterals(sql));
  const publicWrite = grantsPublicWrite(sql);
  const values = { publicWrite: publicWrite ? 'yes' : 'no' };
  return {
    title: destructive ? t('destructiveTitle') : t('changeTitle'),
    description: destructive ? t('destructive', values) : t('change', values),
    confirmText: t('run'),
    destructive: destructive || publicWrite,
  };
}

/** The server's answer when a statement sent read-only turned out to change something. */
export function isReadOnlyRefusal(message: string): boolean {
  return /read-only sql accepts|read-only transaction/i.test(message);
}

/** Asked when a statement that read as a query changed something on the read-only path (a function call, `setval`, ...). */
export function readThatWritesConfirmation(t: ConfirmTexts): RunConfirmation {
  return { title: t('changeTitle'), description: t('readThatWrites'), confirmText: t('run'), destructive: true };
}

export interface PanelSqlRunner<R> {
  /** Runs the SQL; `readOnly` uses the server's READ ONLY transaction that is rolled back. */
  execute: (sql: string, readOnly: boolean) => Promise<R>;
  /** Shows the confirmation; resolves true to run. */
  confirm: (c: RunConfirmation) => Promise<boolean>;
  /** The words of the confirmation. */
  t: ConfirmTexts;
}

/**
 * The AI panel's Run button (#161 stage 5). A statement that reads as a query runs at
 * once, but over the read-only path, so a `SELECT wipe_data()` cannot change anything
 * unasked: when the server refuses it as a change, the person is asked and it runs
 * again on the normal path. Anything else is confirmed before it runs. Null when the
 * person declined.
 */
export async function runPanelSql<R>(sql: string, runner: PanelSqlRunner<R>): Promise<R | null> {
  const confirmation = sqlRunConfirmation(sql, runner.t);
  if (confirmation) {
    if (!(await runner.confirm(confirmation))) return null;
    return runner.execute(sql, false);
  }
  try {
    return await runner.execute(sql, true);
  } catch (err: any) {
    if (!isReadOnlyRefusal(String(err?.message ?? err))) throw err;
    if (!(await runner.confirm(readThatWritesConfirmation(runner.t)))) return null;
    return runner.execute(sql, false);
  }
}

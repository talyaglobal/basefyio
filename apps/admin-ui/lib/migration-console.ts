/**
 * The migration screen's console: what each step of a run says, line by line.
 *
 * Every line comes from something the dashboard already has: the validate
 * answer, the start call, the job's state and progress events, and the final
 * report. Nothing is invented here; this module only words it. Every line goes
 * through `redactSecrets` before it is shown or copied, so a key or password
 * that a server message happened to echo never reaches the screen.
 */
import type {
  ImportJobProgressEvent,
  ImportProgressData,
  SupabaseValidateResult,
} from './types';
import type { SelectionSummary } from './migration-tables';

export type ConsoleLevel = 'info' | 'step' | 'success' | 'warn' | 'error';

export interface ConsoleEntry {
  level: ConsoleLevel;
  text: string;
}

export interface ConsoleLine extends ConsoleEntry {
  id: number;
  /** Epoch ms when the dashboard received it. */
  at: number;
}

/** Lines kept in memory; the oldest go first on a very long run. */
export const CONSOLE_MAX_LINES = 2000;

const REDACTED = '[redacted]';

/**
 * Remove secrets from a line: the exact values the dialog holds, anything shaped
 * like a JWT or a Supabase secret key, a password in a connection URL and a
 * `password=` parameter.
 */
export function redactSecrets(text: string, secrets: readonly (string | null | undefined)[] = []): string {
  let out = String(text ?? '');
  for (const raw of secrets) {
    const secret = typeof raw === 'string' ? raw.trim() : '';
    // Very short values would blank out ordinary words; the patterns below still apply.
    if (secret.length >= 6) out = out.split(secret).join(REDACTED);
  }
  return out
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, REDACTED)
    .replace(/\bsb_secret_[A-Za-z0-9_-]+/g, `sb_secret_${REDACTED}`)
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, `$1${REDACTED}@`)
    .replace(/\b(password|pwd)=([^\s&;]+)/gi, `$1=${REDACTED}`);
}

/**
 * The one answer the API gives for every failure before sign-in (address, network, DNS, TLS). It carries no
 * cause on purpose, so the form adds the same static certificate line under it whatever the cause was.
 */
export const SOURCE_CONNECT_FAILED =
  'Could not connect to the server. Check the address, that it accepts connections from basefyio, and its certificate.';

export const CERTIFICATE_HINT =
  'If the server uses a private or self-signed certificate, add its CA certificate or tick Trust this certificate.';

/** The certificate line to show under a failure message, or '' when the message is not the connection failure. */
export function connectFailureHint(message: string | null | undefined): string {
  return typeof message === 'string' && message.includes(SOURCE_CONNECT_FAILED) ? CERTIFICATE_HINT : '';
}

/** The host of a source URL, never its path, query or credentials. */
export function sourceHost(url: string): string {
  try {
    return new URL(url.trim()).hostname;
  } catch {
    return '';
  }
}

export function formatConsoleTime(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Stamp entries and append them, keeping at most `max` lines. */
export function appendConsoleLines(
  prev: readonly ConsoleLine[],
  entries: readonly ConsoleEntry[],
  opts: { nextId: number; at: number; secrets?: readonly (string | null | undefined)[]; max?: number },
): ConsoleLine[] {
  if (entries.length === 0) return prev as ConsoleLine[];
  const stamped = entries.map((e, i) => ({
    id: opts.nextId + i,
    at: opts.at,
    level: e.level,
    text: redactSecrets(e.text, opts.secrets),
  }));
  const all = [...prev, ...stamped];
  const max = opts.max ?? CONSOLE_MAX_LINES;
  return all.length > max ? all.slice(all.length - max) : all;
}

/** Plain text of the log for the copy action: one line each, time and level first. */
export function consoleToText(lines: readonly ConsoleLine[]): string {
  return lines
    .map((l) => `${formatConsoleTime(l.at)} ${levelTag(l.level)}${l.text}`)
    .join('\n');
}

/** A word for levels that must not rely on colour alone. */
export function levelTag(level: ConsoleLevel): string {
  if (level === 'warn') return 'WARN ';
  if (level === 'error') return 'ERROR ';
  return '';
}

const PHASE_LABEL: Record<ImportJobProgressEvent['step'], string> = {
  database: 'Database: schema, tables, indexes and keys',
  auth: 'Users',
  storage: 'Storage',
  verify: 'Reconciliation',
  completed: 'Finished',
  failed: 'Failed',
};

/** Where the progress stream was, so only what changed is written. */
export interface ProgressCursor {
  step: string;
  detail: string;
  strategy: string;
}

/**
 * Lines for one progress event: a heading when the phase changes, the strategy
 * when it changes, and the detail when it is new. Repeated events (the job is
 * polled) write nothing.
 */
export function progressEventLines(
  event: Pick<ImportJobProgressEvent, 'step' | 'detail' | 'strategy' | 'error'>,
  cursor: ProgressCursor | null,
): { lines: ConsoleEntry[]; cursor: ProgressCursor } {
  const lines: ConsoleEntry[] = [];
  const step = String(event.step ?? '');
  const detail = String(event.detail ?? '').trim();
  const strategy = String(event.strategy ?? '').trim();
  const next: ProgressCursor = {
    step,
    detail: detail || cursor?.detail || '',
    strategy: strategy || cursor?.strategy || '',
  };

  if (step === 'failed') {
    if (cursor?.step !== 'failed') {
      lines.push({ level: 'error', text: `Migration failed: ${event.error || detail || 'no reason given'}` });
    }
    return { lines, cursor: next };
  }

  if (step !== cursor?.step && step !== 'completed' && step in PHASE_LABEL) {
    lines.push({ level: 'step', text: `${PHASE_LABEL[step as ImportJobProgressEvent['step']]}` });
  }
  if (strategy && strategy !== cursor?.strategy) {
    lines.push({ level: 'info', text: `Reading the source with ${strategy}` });
  }
  if (detail && (detail !== cursor?.detail || step !== cursor?.step)) {
    lines.push({ level: step === 'completed' ? 'success' : 'info', text: detail });
  }
  return { lines, cursor: next };
}

/** A queue state from the job stream, worded. */
export function queueStateLine(state: string): ConsoleEntry | null {
  if (state === 'waiting' || state === 'delayed') return { level: 'info', text: 'Queued, waiting for a worker' };
  if (state === 'active') return { level: 'info', text: 'A worker picked up the job' };
  return null;
}

export function validationLines(
  result: Pick<SupabaseValidateResult, 'tableCount' | 'projectName'> & Partial<SupabaseValidateResult>,
  host: string,
  passwordGiven: boolean,
): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    {
      level: 'success',
      text: `Connected to ${host || 'the source'}: ${result.tableCount} table${result.tableCount === 1 ? '' : 's'} found${result.projectName ? ` (project ${result.projectName})` : ''}`,
    },
  ];
  if (result.catalog === 'direct') {
    out.push({ level: 'success', text: 'Direct database connection opened: row estimates, indexes and keys read from the source catalogue' });
  } else if (passwordGiven) {
    out.push({
      level: 'warn',
      text: `The database password did not open a direct connection${result.directError ? `: ${result.directError}` : ''}. Tables are listed from the API only.`,
    });
  } else {
    out.push({
      level: 'info',
      text: 'Listed through the API. Add the database password and validate again to read row estimates, indexes and foreign keys.',
    });
  }
  return out;
}

const n = (v: number) => v.toLocaleString('en-US');

/** The plan's line about indexes and foreign keys: a count, or "skipped" for what the person chose not to copy. */
export function schemaPlanLines(sum: Pick<SelectionSummary, 'indexes' | 'foreignKeys'>): ConsoleEntry[] {
  const keys =
    sum.foreignKeys === 'skipped'
      ? 'foreign keys: skipped (by choice)'
      : `foreign keys between the selected tables: ${sum.foreignKeys}`;
  const text =
    sum.indexes === 'skipped'
      ? `Indexes: skipped (by choice); ${keys}`
      : sum.indexes != null
        ? `Indexes: ${sum.indexes}; ${keys}`
        : keys.charAt(0).toUpperCase() + keys.slice(1);
  const out: ConsoleEntry[] = [{ level: 'info', text }];
  if (sum.indexes === 'skipped' || sum.foreignKeys === 'skipped') {
    out.push({ level: 'info', text: 'Primary keys and unique constraints are always copied.' });
  }
  return out;
}

const plural = (kind: string, count: number) => (count === 1 ? kind : /(x|s|ch|sh)$/.test(kind) ? `${kind}es` : `${kind}s`);

/** One line per table of the report (source count, rows sent, rows here, key state) and one per table that failed. */
export function tableReportLines(progress: ImportProgressData, opts: { sync?: boolean } = {}): ConsoleEntry[] {
  const out: ConsoleEntry[] = [];
  const verb = opts.sync ? 'added' : 'copied';
  if (progress.tables && progress.tables.length > 0) {
    out.push({ level: 'step', text: `Tables (${progress.tables.length})` });
    for (const t of progress.tables) {
      const parts = [
        `source ${t.sourceRows == null ? 'unknown' : n(t.sourceRows)}`,
        `${verb} ${n(t.importedRows)}`,
      ];
      if (t.destinationRows != null) parts.push(`here ${n(t.destinationRows)}`);
      if (t.strategy) parts.push(t.strategy);
      if (t.primaryKey === 'missing') parts.push('no primary key');
      if (t.primaryKey === 'added') parts.push('primary key added');
      const text = `${t.table}: ${parts.join(' · ')}${t.note ? ` (${t.note})` : ''}`;
      out.push({ level: t.rowCountMismatch || t.note ? 'warn' : 'info', text: t.rowCountMismatch ? `${text}: row counts differ` : text });
    }
  }
  for (const name of progress.database.failedTables) {
    out.push({ level: 'error', text: `Table ${name} could not be copied` });
  }
  return out;
}

/** What was read back from the new database after the copy. */
export function verificationLines(v: ImportProgressData['verification']): ConsoleEntry[] {
  if (!v) return [];
  const out: ConsoleEntry[] = [
    {
      level: v.matchesReported ? 'success' : 'warn',
      text: `Reconciliation: ${n(v.tablesInTarget)} tables and ${n(v.rowsInTarget)} rows read back from the new database${v.matchesReported ? ', matching the copy' : ', not matching what was sent'}`,
    },
  ];
  if (v.emptyTables.length > 0) {
    out.push({ level: 'warn', text: `Empty after the copy: ${v.emptyTables.slice(0, 20).join(', ')}${v.emptyTables.length > 20 ? ', …' : ''}` });
  }
  return out;
}

/** The run's report as console lines: each table, users, storage, reconciliation, issues and a summary. */
export function resultLines(progress: ImportProgressData, opts: { sync?: boolean } = {}): ConsoleEntry[] {
  const out: ConsoleEntry[] = [...tableReportLines(progress, opts)];

  const auth = progress.auth;
  out.push({
    level: auth.skipped > 0 ? 'warn' : 'info',
    text: `Users: ${n(auth.users)} ${opts.sync ? 'new' : 'added'}${auth.passwords ? `, ${n(auth.passwords)} passwords kept` : ''}${auth.skipped ? `, ${n(auth.skipped)} skipped` : ''}`,
  });

  const st = progress.storage;
  const expected = st.expectedObjects;
  out.push({
    level: expected != null && expected > st.objects ? 'warn' : 'info',
    text: `Storage: ${n(st.buckets)} bucket${st.buckets === 1 ? '' : 's'}, ${n(st.objects)} file${st.objects === 1 ? '' : 's'}${expected != null && expected !== st.objects ? ` of ${n(expected)} listed at the source` : ''}`,
  });

  out.push(...verificationLines(progress.verification));

  // What the run left out, such as indexes the person chose not to copy: "12 indexes not copied (by choice)".
  for (const e of progress.notMigrated ?? []) {
    out.push({ level: 'info', text: `${e.name ? `${e.name}: ` : ''}${n(e.count)} ${plural(e.kind, e.count)} ${e.reason}` });
  }

  for (const w of progress.warnings) out.push({ level: 'warn', text: w });

  const issues = progress.warnings.length + progress.database.failedTables.length + (auth.skipped > 0 ? 1 : 0);
  const summary = `${n(progress.database.tables)} tables, ${n(progress.database.rows)} rows, ${n(auth.users)} users, ${n(st.objects)} files`;
  out.push(
    issues > 0
      ? { level: 'warn', text: `${opts.sync ? 'Sync' : 'Migration'} finished with ${issues} issue${issues === 1 ? '' : 's'}: ${summary}` }
      : { level: 'success', text: `${opts.sync ? 'Sync' : 'Migration'} finished: ${summary}` },
  );
  return out;
}

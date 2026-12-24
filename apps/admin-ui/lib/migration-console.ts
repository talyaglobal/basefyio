/**
 * The migration screen's console: what each step of a run says, line by line.
 *
 * Every line comes from something the dashboard already has: the validate
 * answer, the start call, the job's state and progress events, and the final
 * report. Nothing is invented here; this module only words it. Every line goes
 * through `redactSecrets` before it is shown or copied, so a key or password
 * that a server message happened to echo never reaches the screen.
 */
import { formatNumber } from '@/lib/format';
import type { Translator } from '@/lib/i18n/translator';
import type {
  ImportJobProgressEvent,
  ImportProgressData,
  SupabaseValidateResult,
} from './types';
import type { CutReference, SelectionSummary } from './migration-tables';

export type ConsoleLevel = 'info' | 'step' | 'success' | 'warn' | 'error';

export interface ConsoleEntry {
  level: ConsoleLevel;
  text: string;
}

/** The words of the console: every helper that writes a line takes them. */
export type ConsoleTranslator = Translator<'migrationConsole'>;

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

/** True for the server's own text of that one failure. A translated text never matches: ask `sourceFailureOf`. */
export function isConnectFailure(message: string | null | undefined): boolean {
  return typeof message === 'string' && message.includes(SOURCE_CONNECT_FAILED);
}

/** A failed connection test or start: the text the form shows, and whether it is that one failure. */
export interface SourceFailure {
  text: string;
  connect: boolean;
}

/** `text` is what the person reads, in their language; what failed is decided from the error (its text for an API without codes). */
export function sourceFailureOf(err: unknown, text: string): SourceFailure {
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown };
  return { text, connect: code === 'SOURCE_CONNECT_FAILED' || (typeof message === 'string' && isConnectFailure(message)) };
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

/** The phases that get a heading; an end (completed, failed) writes its own line. */
const PHASES = ['database', 'auth', 'storage', 'verify'] as const;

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
  t: ConsoleTranslator,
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
      const reason = event.error || detail;
      lines.push({ level: 'error', text: reason ? t('progress.failed', { reason }) : t('progress.failedNoReason') });
    }
    return { lines, cursor: next };
  }

  const phase = PHASES.find((p) => p === step);
  if (phase && step !== cursor?.step) lines.push({ level: 'step', text: t(`progress.${phase}`) });
  if (strategy && strategy !== cursor?.strategy) {
    lines.push({ level: 'info', text: t('progress.strategy', { strategy }) });
  }
  if (detail && (detail !== cursor?.detail || step !== cursor?.step)) {
    lines.push({ level: step === 'completed' ? 'success' : 'info', text: detail });
  }
  return { lines, cursor: next };
}

/** A queue state from the job stream, worded. */
export function queueStateLine(state: string, t: ConsoleTranslator): ConsoleEntry | null {
  if (state === 'waiting' || state === 'delayed') return { level: 'info', text: t('progress.queued') };
  if (state === 'active') return { level: 'info', text: t('progress.active') };
  return null;
}

/** The two lines about TLS: the certificate was checked, or accepted unchecked. */
export function certificateLine(verified: boolean, t: ConsoleTranslator): ConsoleEntry {
  return verified
    ? { level: 'info', text: t('connected.certificateVerified') }
    : { level: 'warn', text: t('connected.certificateTrusted') };
}

/** Which of two optional figures a line prints: the message has a whole sentence for each case. */
export function knownFigures(rows: number | null | undefined, size: number | null | undefined): 'both' | 'rows' | 'size' | 'none' {
  if (rows != null) return size != null ? 'both' : 'rows';
  return size != null ? 'size' : 'none';
}

export function validationLines(
  result: Pick<SupabaseValidateResult, 'tableCount' | 'projectName'> & Partial<SupabaseValidateResult>,
  host: string,
  passwordGiven: boolean,
  t: ConsoleTranslator,
): ConsoleEntry[] {
  const source = { host: host ? 'known' : 'unknown', address: host, tables: result.tableCount };
  const out: ConsoleEntry[] = [
    {
      level: 'success',
      text: result.projectName
        ? t('connected.supabaseNamed', { ...source, project: result.projectName })
        : t('connected.supabase', source),
    },
  ];
  if (result.catalog === 'direct') {
    out.push({ level: 'success', text: t('connected.direct') });
  } else if (passwordGiven) {
    out.push({
      level: 'warn',
      text: result.directError ? t('connected.directFailedReason', { reason: result.directError }) : t('connected.directFailed'),
    });
  } else {
    out.push({ level: 'info', text: t('connected.apiOnly') });
  }
  return out;
}

/** How many of the source's tables were picked, with the rows the source gave a number for. */
export function pickedTablesLine(
  sum: SelectionSummary,
  total: number,
  key: 'plan.tables' | 'plan.appwriteCollections' | 'plan.pocketbaseCollections',
  t: ConsoleTranslator,
): ConsoleEntry {
  const known = sum.rowsUnknown === sum.tables ? 'none' : sum.rowsUnknown ? 'partly' : 'all';
  return { level: 'info', text: t(key, { known, count: sum.tables, total, rows: sum.rows, unknown: sum.rowsUnknown }) };
}

/** The foreign keys that point at a table left out (the first 20). */
export function cutReferenceLines(cuts: readonly CutReference[], t: ConsoleTranslator): ConsoleEntry[] {
  return cuts.slice(0, 20).map((cut) => ({ level: 'warn', text: t('plan.cutReference', { from: cut.from, to: cut.to }) }));
}

/** The plan's line about indexes and foreign keys: a count, or "skipped" for what the person chose not to copy. */
export function schemaPlanLines(sum: Pick<SelectionSummary, 'indexes' | 'foreignKeys'>, t: ConsoleTranslator): ConsoleEntry[] {
  const text = t('plan.schema', {
    indexState: sum.indexes === 'skipped' ? 'skipped' : sum.indexes != null ? 'known' : 'unknown',
    keyState: sum.foreignKeys === 'skipped' ? 'skipped' : 'copied',
    indexes: sum.indexes ?? '',
    keys: sum.foreignKeys,
  });
  const out: ConsoleEntry[] = [{ level: 'info', text }];
  if (sum.indexes === 'skipped' || sum.foreignKeys === 'skipped') {
    out.push({ level: 'info', text: t('plan.keysAlwaysCopied') });
  }
  return out;
}

// The kind is the server's English word ("index"), so its plural is English too.
const plural = (kind: string, count: number) => (count === 1 ? kind : /(x|s|ch|sh)$/.test(kind) ? `${kind}es` : `${kind}s`);

/** One line per table of the report (source count, rows sent, rows here, key state) and one per table that failed. */
export function tableReportLines(progress: ImportProgressData, t: ConsoleTranslator, opts: { sync?: boolean } = {}): ConsoleEntry[] {
  const out: ConsoleEntry[] = [];
  if (progress.tables && progress.tables.length > 0) {
    out.push({ level: 'step', text: t('report.tables', { count: progress.tables.length }) });
    for (const row of progress.tables) {
      const parts = [
        row.sourceRows == null ? t('report.sourceUnknown') : t('report.source', { count: row.sourceRows }),
        opts.sync ? t('report.added', { count: row.importedRows }) : t('report.copied', { count: row.importedRows }),
      ];
      if (row.destinationRows != null) parts.push(t('report.here', { count: row.destinationRows }));
      if (row.strategy) parts.push(row.strategy);
      if (row.primaryKey === 'missing') parts.push(t('report.primaryKeyMissing'));
      if (row.primaryKey === 'added') parts.push(t('report.primaryKeyAdded'));
      const line = `${row.table}: ${parts.join(' · ')}${row.note ? ` (${row.note})` : ''}`;
      out.push({
        level: row.rowCountMismatch || row.note ? 'warn' : 'info',
        text: row.rowCountMismatch ? t('report.countsDiffer', { line }) : line,
      });
    }
  }
  for (const name of progress.database.failedTables) {
    out.push({ level: 'error', text: t('report.tableFailed', { name }) });
  }
  return out;
}

/** What was read back from the new database after the copy. */
export function verificationLines(v: ImportProgressData['verification'], t: ConsoleTranslator): ConsoleEntry[] {
  if (!v) return [];
  const counts = { tables: v.tablesInTarget, rows: v.rowsInTarget };
  const out: ConsoleEntry[] = [
    v.matchesReported
      ? { level: 'success', text: t('report.reconciled', counts) }
      : { level: 'warn', text: t('report.notReconciled', counts) },
  ];
  if (v.emptyTables.length > 0) {
    const tables = `${v.emptyTables.slice(0, 20).join(', ')}${v.emptyTables.length > 20 ? ', …' : ''}`;
    out.push({ level: 'warn', text: t('report.emptyTables', { tables }) });
  }
  return out;
}

/** The run's report as console lines: each table, users, storage, reconciliation, issues and a summary. */
export function resultLines(progress: ImportProgressData, t: ConsoleTranslator, opts: { sync?: boolean } = {}): ConsoleEntry[] {
  const out: ConsoleEntry[] = [...tableReportLines(progress, t, opts)];
  const sync = opts.sync ? 'yes' : 'no';

  const auth = progress.auth;
  const users = [t('report.users', { sync, count: auth.users })];
  if (auth.passwords) users.push(t('report.passwordsKept', { count: auth.passwords }));
  if (auth.skipped) users.push(t('report.usersSkipped', { count: auth.skipped }));
  out.push({ level: auth.skipped > 0 ? 'warn' : 'info', text: users.join(', ') });

  const st = progress.storage;
  const expected = st.expectedObjects;
  const stored = { buckets: st.buckets, files: st.objects };
  out.push({
    level: expected != null && expected > st.objects ? 'warn' : 'info',
    text: expected != null && expected !== st.objects ? t('report.storageOf', { ...stored, expected }) : t('report.storage', stored),
  });

  out.push(...verificationLines(progress.verification, t));

  // What the run left out, such as indexes the person chose not to copy: "12 indexes not copied (by choice)".
  for (const e of progress.notMigrated ?? []) {
    out.push({ level: 'info', text: `${e.name ? `${e.name}: ` : ''}${formatNumber(e.count)} ${plural(e.kind, e.count)} ${e.reason}` });
  }

  for (const w of progress.warnings) out.push({ level: 'warn', text: w });

  const issues = progress.warnings.length + progress.database.failedTables.length + (auth.skipped > 0 ? 1 : 0);
  const totals = { sync, tables: progress.database.tables, rows: progress.database.rows, users: auth.users, files: st.objects };
  out.push(
    issues > 0
      ? { level: 'warn', text: t('finished.supabaseIssues', { ...totals, issues }) }
      : { level: 'success', text: t('finished.supabase', totals) },
  );
  return out;
}

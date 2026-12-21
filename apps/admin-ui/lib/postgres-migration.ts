/**
 * The PostgreSQL source on the migration screen: the connection form, the request bodies built from it, the
 * `user@host:port/database` text the console may show (never the password), and the console lines for the
 * validation, the plan and the report.
 *
 * A PostgreSQL source is relational: it has no proposal step. Tables, indexes and foreign keys use the same pick
 * and schema options as the other relational source.
 */
import type { ConsoleEntry } from './migration-console';
import { schemaPlanLines, tableReportLines, verificationLines } from './migration-console';
import type { CutReference, SelectionSummary, SchemaObjectChoice } from './migration-tables';
import type {
  ImportProgressData,
  NotMigratedEntry,
  PostgresConnectionInput,
  PostgresImportRequest,
  PostgresValidateRequest,
  PostgresValidateResult,
} from './types';
import { formatBytes, notMigratedLines } from './firestore-migration';

/** Largest CA certificate the server takes (16 KB). */
export const MAX_CA_BYTES = 16 * 1024;
export const DEFAULT_PG_PORT = 5432;

export type PostgresConnectionMode = 'string' | 'fields';

/** What the person typed. Held in memory only; the password and the connection string are secrets. */
export interface PostgresForm {
  mode: PostgresConnectionMode;
  connectionString: string;
  host: string;
  /** Text as typed; empty means the default port. */
  port: string;
  database: string;
  user: string;
  password: string;
  trustCertificate: boolean;
  caCertificate: string;
}

export const EMPTY_POSTGRES_FORM: PostgresForm = {
  mode: 'string',
  connectionString: '',
  host: '',
  port: String(DEFAULT_PG_PORT),
  database: '',
  user: '',
  password: '',
  trustCertificate: false,
  caCertificate: '',
};

const SCHEME = /^postgres(?:ql)?:\/\//i;

/** The port as a number: the default when empty, null when it is not a port. */
export function parsePort(raw: string): number | null {
  const text = raw.trim();
  if (text === '') return DEFAULT_PG_PORT;
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Why the form cannot be tested yet; empty when it can. */
export function connectionProblem(form: PostgresForm): string {
  if (utf8Length(form.caCertificate) > MAX_CA_BYTES) return 'The CA certificate is larger than 16 KB.';
  if (form.mode === 'string') {
    const raw = form.connectionString.trim();
    if (!raw) return 'Enter the source connection.';
    if (!SCHEME.test(raw)) return 'The connection string must start with postgresql:// or postgres://.';
    return '';
  }
  // An empty database is allowed: the test then lists the databases on the server to pick one.
  if (!form.host.trim() || !form.user.trim()) return 'Enter the source connection.';
  if (parsePort(form.port) == null) return 'The port must be a number from 1 to 65535.';
  return '';
}

/**
 * The database a request names: the string's (or the one picked from the server's list next to a string that names
 * none), or the field. Empty: the test lists the databases on the server.
 */
export function postgresDatabaseOf(form: PostgresForm): string {
  if (form.mode === 'string') return parseConnectionString(form.connectionString)?.database || form.database.trim();
  return form.database.trim();
}

/**
 * The connection part of a request: the connection string OR the separate fields, never both. A database picked from
 * the server's list goes next to a string that names none. The certificate options are sent only when they are set.
 */
export function connectionInput(form: PostgresForm): PostgresConnectionInput {
  const picked = form.database.trim();
  const out: PostgresConnectionInput =
    form.mode === 'string'
      ? {
          connectionString: form.connectionString.trim(),
          ...(picked && !parseConnectionString(form.connectionString)?.database ? { database: picked } : {}),
        }
      : {
          host: form.host.trim(),
          port: parsePort(form.port) ?? DEFAULT_PG_PORT,
          database: form.database.trim(),
          user: form.user.trim(),
          ...(form.password !== '' ? { password: form.password } : {}),
        };
  if (form.trustCertificate) out.trustCertificate = true;
  const ca = form.caCertificate.trim();
  if (ca) out.caCertificate = ca;
  return out;
}

export function validateBody(form: PostgresForm, teamId: string): PostgresValidateRequest {
  return { ...connectionInput(form), teamId };
}

export function importBody(
  form: PostgresForm,
  opts: { teamId: string; name: string; tables?: string[]; schemaChoice: SchemaObjectChoice },
): PostgresImportRequest {
  return {
    ...connectionInput(form),
    teamId: opts.teamId,
    name: opts.name,
    ...(opts.tables ? { tables: opts.tables } : {}),
    // The schema copy is always a direct connection, so both choices apply.
    includeIndexes: opts.schemaChoice.indexes !== false,
    includeForeignKeys: opts.schemaChoice.foreignKeys !== false,
  };
}

interface ParsedConnection {
  user: string;
  password: string;
  host: string;
  port: number;
  database: string;
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** The parts of a connection string, or null when it cannot be read safely. */
function parseConnectionString(raw: string): ParsedConnection | null {
  const text = raw.trim();
  if (!SCHEME.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  // A password with an unencoded "/" or "?" moves the credentials out of the authority: do not guess.
  if (!url.username && !url.password && text.includes('@')) return null;
  if (!url.hostname) return null;
  const port = url.port ? Number(url.port) : DEFAULT_PG_PORT;
  return {
    user: decode(url.username),
    password: decode(url.password),
    host: url.hostname,
    port: Number.isFinite(port) ? port : DEFAULT_PG_PORT,
    database: decode(url.pathname.replace(/^\//, '')),
  };
}

function displayOf(p: { user: string; host: string; port: number; database: string }): string {
  return `${p.user ? `${p.user}@` : ''}${p.host}:${p.port}${p.database ? `/${p.database}` : ''}`;
}

/**
 * `user@host:port/database`, the only form of the connection the console shows. It is built from the parsed
 * parts, never by cutting the password out of the text, so no part of a password can slip through. Empty when
 * the form is not complete or the string cannot be read.
 */
export function connectionDisplay(form: PostgresForm): string {
  if (form.mode === 'string') {
    const parsed = parseConnectionString(form.connectionString);
    return parsed ? displayOf({ ...parsed, database: parsed.database || form.database.trim() }) : '';
  }
  if (!form.host.trim()) return '';
  return displayOf({
    user: form.user.trim(),
    host: form.host.trim(),
    port: parsePort(form.port) ?? DEFAULT_PG_PORT,
    database: form.database.trim(),
  });
}

/** Everything the console must never print for this form: the string, the password as typed and as encoded in a URL. */
export function connectionSecrets(form: PostgresForm): string[] {
  const out: string[] = [form.connectionString.trim(), form.password];
  const parsed = parseConnectionString(form.connectionString);
  if (parsed) {
    out.push(parsed.password);
    try {
      out.push(new URL(form.connectionString.trim()).password);
    } catch {
      /* parsed above */
    }
  }
  return [...new Set(out.filter((s) => s.trim() !== ''))];
}

const n = (v: number) => v.toLocaleString('en-US');
const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** How much the report says did not come across (an entry with no count counts once). */
export function notMigratedTotal(entries: readonly NotMigratedEntry[] | undefined): number {
  return (entries ?? []).reduce((sum, e) => sum + Math.max(1, e.count), 0);
}

/** Console lines for a tested connection. */
export function postgresValidationLines(result: PostgresValidateResult): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    {
      level: 'success',
      text: `Connected to ${result.user}@${result.host}/${result.database}: ${result.version}`,
    },
    result.tls.verified
      ? { level: 'info', text: 'The connection is encrypted and the server certificate was verified' }
      : { level: 'warn', text: 'The connection is encrypted, but the server certificate was not verified (trusted by your choice)' },
  ];
  const rows = result.estimatedRows != null ? `, about ${n(result.estimatedRows)} rows` : '';
  const size = result.sizeBytes != null ? `; database size ${formatBytes(result.sizeBytes)}` : '';
  out.push({
    level: 'info',
    text: `${n(result.tableCount)} ${plural(result.tableCount, 'table', 'tables')} in the public schema${rows}${size}`,
  });
  if (result.tooLarge && result.sizeBytes != null && result.maxSourceBytes != null) {
    out.push({
      level: 'warn',
      text: `The database is ${formatBytes(result.sizeBytes)}, above the limit of ${formatBytes(result.maxSourceBytes)}. Pick fewer tables: Start checks the picked tables against the limit.`,
    });
  }
  if (result.writeWarning) out.push({ level: 'warn', text: result.writeWarning });
  for (const w of result.warnings) out.push({ level: 'warn', text: w });
  out.push(...notMigratedLines(result.notMigrated));
  return out;
}

/** The plan written when a PostgreSQL run starts. */
export function postgresPlanLines(opts: {
  display: string;
  version?: string;
  targetName: string;
  selection: SelectionSummary;
  tableTotal: number;
  cuts: readonly CutReference[];
  trusted: boolean;
}): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    { level: 'step', text: 'Plan' },
    {
      level: 'info',
      text: `Source: ${opts.version || 'PostgreSQL'}${opts.display ? ` at ${opts.display}` : ''} (read only)`,
    },
    { level: 'info', text: `Target: new project "${opts.targetName}" with a relational database (PostgreSQL)` },
  ];
  const sum = opts.selection;
  const rows =
    sum.rowsUnknown === sum.tables
      ? ''
      : `, about ${n(sum.rows)} rows${sum.rowsUnknown ? ` (${sum.rowsUnknown} not counted)` : ''}`;
  out.push({ level: 'info', text: `Tables: ${sum.tables} of ${opts.tableTotal} selected${rows}` });
  out.push(...schemaPlanLines(sum));
  for (const cut of opts.cuts.slice(0, 20)) {
    out.push({ level: 'warn', text: `Foreign key ${cut.from} → ${cut.to} will be left out: ${cut.to} is not selected` });
  }
  if (opts.trusted) {
    out.push({ level: 'warn', text: 'The server certificate is not verified for this connection.' });
  }
  out.push({ level: 'info', text: 'Users and files are not part of a PostgreSQL migration.' });
  return out;
}

/** The report of a PostgreSQL run as console lines: tables, reconciliation, what did not come across. */
export function postgresResultLines(progress: ImportProgressData): ConsoleEntry[] {
  const out: ConsoleEntry[] = [...tableReportLines(progress), ...verificationLines(progress.verification)];
  out.push(...notMigratedLines(progress.notMigrated));
  for (const w of progress.warnings) out.push({ level: 'warn', text: w });
  const summary = `${n(progress.database.tables)} ${plural(progress.database.tables, 'table', 'tables')}, ${n(progress.database.rows)} ${plural(progress.database.rows, 'row', 'rows')}`;
  const issues = progress.warnings.length + progress.database.failedTables.length;
  out.push(
    issues > 0
      ? { level: 'warn', text: `Migration finished with ${issues} issue${issues === 1 ? '' : 's'}: ${summary}` }
      : { level: 'success', text: `Migration finished: ${summary}` },
  );
  return out;
}

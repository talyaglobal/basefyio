/**
 * The MySQL source on the migration screen (also MariaDB, PlanetScale and other servers that speak the MySQL
 * protocol): the connection form, the request bodies built from it, the `user@host:port/database` text the console
 * may show (never the password), and the console lines for the validation and the plan. The report reads as the
 * PostgreSQL one.
 *
 * A MySQL source is relational: no proposal step. Tables, indexes and foreign keys use the same pick and schema
 * options as the other relational sources. The form has the PostgreSQL form's shape.
 */
import type { ConsoleEntry } from './migration-console';
import { schemaPlanLines } from './migration-console';
import type { CutReference, SelectionSummary, SchemaObjectChoice } from './migration-tables';
import type { MysqlConnectionInput, MysqlImportRequest, MysqlValidateResult } from './types';
import { formatBytes, notMigratedLines } from './firestore-migration';
import { MAX_CA_BYTES, postgresResultLines, type PostgresForm } from './postgres-migration';

export const DEFAULT_MYSQL_PORT = 3306;

/** What the person typed. Held in memory only; the password and the connection string are secrets. */
export type MysqlForm = PostgresForm;

export const EMPTY_MYSQL_FORM: MysqlForm = {
  mode: 'string',
  connectionString: '',
  host: '',
  port: String(DEFAULT_MYSQL_PORT),
  database: '',
  user: '',
  password: '',
  trustCertificate: false,
  caCertificate: '',
};

const SCHEME = /^(?:mysql|mariadb):\/\//i;

/** The port as a number: the default when empty, null when it is not a port. */
export function parseMysqlPort(raw: string): number | null {
  const text = raw.trim();
  if (text === '') return DEFAULT_MYSQL_PORT;
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
}

/** Why the form cannot be tested yet; empty when it can. */
export function mysqlConnectionProblem(form: MysqlForm): string {
  if (new TextEncoder().encode(form.caCertificate).length > MAX_CA_BYTES) return 'The CA certificate is larger than 16 KB.';
  if (form.mode === 'string') {
    const raw = form.connectionString.trim();
    if (!raw) return 'Enter the source connection.';
    if (!SCHEME.test(raw)) return 'The connection string must start with mysql:// or mariadb://.';
    // A string without a database is allowed: the test then lists the databases on the server to pick one.
    return '';
  }
  if (!form.host.trim() || !form.user.trim()) return 'Enter the source connection.';
  if (parseMysqlPort(form.port) == null) return 'The port must be a number from 1 to 65535.';
  return '';
}

/** The database a request names (the string's, a pick next to it, or the field); empty lists the server's databases. */
export function mysqlDatabaseOf(form: MysqlForm): string {
  if (form.mode === 'string') return parseConnectionString(form.connectionString)?.database || form.database.trim();
  return form.database.trim();
}

/**
 * The connection part of a request: the connection string OR the separate fields, never both. A database picked from
 * the server's list goes next to a string that names none.
 */
export function mysqlConnectionInput(form: MysqlForm): MysqlConnectionInput {
  const picked = form.database.trim();
  const out: MysqlConnectionInput =
    form.mode === 'string'
      ? {
          connectionString: form.connectionString.trim(),
          ...(picked && !parseConnectionString(form.connectionString)?.database ? { database: picked } : {}),
        }
      : {
          host: form.host.trim(),
          port: parseMysqlPort(form.port) ?? DEFAULT_MYSQL_PORT,
          database: form.database.trim(),
          user: form.user.trim(),
          ...(form.password !== '' ? { password: form.password } : {}),
        };
  if (form.trustCertificate) out.trustCertificate = true;
  const ca = form.caCertificate.trim();
  if (ca) out.caCertificate = ca;
  return out;
}

export function mysqlImportBody(
  form: MysqlForm,
  opts: { teamId: string; name: string; tables?: string[]; schemaChoice: SchemaObjectChoice },
): MysqlImportRequest {
  return {
    ...mysqlConnectionInput(form),
    teamId: opts.teamId,
    name: opts.name,
    ...(opts.tables ? { tables: opts.tables } : {}),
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
    // mysql:// is not a scheme the URL parser knows; read it as http:// for the authority and the path only.
    url = new URL(text.replace(SCHEME, 'http://'));
  } catch {
    return null;
  }
  // A password with an unencoded "/" or "?" moves the credentials out of the authority: do not guess.
  if (!url.username && !url.password && text.includes('@')) return null;
  if (!url.hostname) return null;
  const port = url.port ? Number(url.port) : DEFAULT_MYSQL_PORT;
  return {
    user: decode(url.username),
    password: decode(url.password),
    host: url.hostname,
    port: Number.isFinite(port) ? port : DEFAULT_MYSQL_PORT,
    database: decode(url.pathname.replace(/^\//, '')),
  };
}

function displayOf(p: { user: string; host: string; port: number; database: string }): string {
  return `${p.user ? `${p.user}@` : ''}${p.host}:${p.port}${p.database ? `/${p.database}` : ''}`;
}

/** `user@host:port/database`, built from the parsed parts (never by cutting the password out of the text). */
export function mysqlConnectionDisplay(form: MysqlForm): string {
  if (form.mode === 'string') {
    const parsed = parseConnectionString(form.connectionString);
    return parsed ? displayOf({ ...parsed, database: parsed.database || form.database.trim() }) : '';
  }
  if (!form.host.trim()) return '';
  return displayOf({
    user: form.user.trim(),
    host: form.host.trim(),
    port: parseMysqlPort(form.port) ?? DEFAULT_MYSQL_PORT,
    database: form.database.trim(),
  });
}

/** Everything the console must never print for this form: the string, the password as typed and as encoded in a URL. */
export function mysqlConnectionSecrets(form: MysqlForm): string[] {
  const out: string[] = [form.connectionString.trim(), form.password];
  const parsed = parseConnectionString(form.connectionString);
  if (parsed) {
    out.push(parsed.password);
    try {
      out.push(new URL(form.connectionString.trim().replace(SCHEME, 'http://')).password);
    } catch {
      /* parsed above */
    }
  }
  return [...new Set(out.filter((s) => s.trim() !== ''))];
}

const n = (v: number) => v.toLocaleString('en-US');
const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** Console lines for a tested connection. */
export function mysqlValidationLines(result: MysqlValidateResult): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    { level: 'success', text: `Connected to ${result.user}@${result.host}/${result.database}: ${result.version}` },
    result.tls.verified
      ? { level: 'info', text: 'The connection is encrypted and the server certificate was verified' }
      : { level: 'warn', text: 'The connection is encrypted, but the server certificate was not verified (trusted by your choice)' },
  ];
  const rows = result.estimatedRows != null ? `, about ${n(result.estimatedRows)} rows` : '';
  const size = result.sizeBytes != null ? `; database size ${formatBytes(result.sizeBytes)}` : '';
  out.push({ level: 'info', text: `${n(result.tableCount)} ${plural(result.tableCount, 'table', 'tables')} in ${result.database}${rows}${size}` });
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

/** The plan written when a MySQL run starts. */
export function mysqlPlanLines(opts: {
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
    { level: 'info', text: `Source: ${opts.version || 'MySQL'}${opts.display ? ` at ${opts.display}` : ''} (read only)` },
    { level: 'info', text: `Target: new project "${opts.targetName}" with a relational database (PostgreSQL)` },
  ];
  const sum = opts.selection;
  const rows = sum.rowsUnknown === sum.tables ? '' : `, about ${n(sum.rows)} rows${sum.rowsUnknown ? ` (${sum.rowsUnknown} not counted)` : ''}`;
  out.push({ level: 'info', text: `Tables: ${sum.tables} of ${opts.tableTotal} selected${rows}` });
  out.push({ level: 'info', text: 'Column types are converted by the published MySQL to PostgreSQL mapping; a type it does not know becomes text, with a warning.' });
  out.push(...schemaPlanLines(sum));
  for (const cut of opts.cuts.slice(0, 20)) {
    out.push({ level: 'warn', text: `Foreign key ${cut.from} → ${cut.to} will be left out: ${cut.to} is not selected` });
  }
  if (opts.trusted) out.push({ level: 'warn', text: 'The server certificate is not verified for this connection.' });
  out.push({ level: 'info', text: 'Users and files are not part of a MySQL migration.' });
  return out;
}

/** The report of a MySQL run: the same lines as a PostgreSQL run. */
export const mysqlResultLines = postgresResultLines;

/** The read-only login the pane suggests. */
export const MYSQL_READ_ONLY_USER =
  "CREATE USER 'basefyio_reader'@'%' IDENTIFIED BY '…' REQUIRE SSL;\nGRANT SELECT, SHOW VIEW ON your_database.* TO 'basefyio_reader'@'%';";

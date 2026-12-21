/**
 * The SQL Server source on the migration screen (also Azure SQL Database and Azure SQL Managed Instance): the
 * connection form, the request bodies built from it, the `user@host:port/database` text the console may show (never
 * the password), and the console lines for the validation and the plan. The report reads as the PostgreSQL one.
 *
 * A SQL Server source is relational: no proposal step. Tables, indexes and foreign keys use the same pick and schema
 * options as the other relational sources. Every table lands in `public`. The form has the PostgreSQL form's shape.
 *
 * Three connection string forms are read here only to show the address and to keep the password out of the console;
 * the server parses and checks the string itself.
 */
import type { ConsoleEntry } from './migration-console';
import { schemaPlanLines } from './migration-console';
import type { CutReference, SelectionSummary, SchemaObjectChoice } from './migration-tables';
import type { MssqlConnectionInput, MssqlImportRequest, MssqlValidateResult } from './types';
import { formatBytes, notMigratedLines } from './firestore-migration';
import { MAX_CA_BYTES, postgresResultLines, type PostgresForm } from './postgres-migration';

export const DEFAULT_MSSQL_PORT = 1433;

/** What the person typed. Held in memory only; the password and the connection string are secrets. */
export type MssqlForm = PostgresForm;

export const EMPTY_MSSQL_FORM: MssqlForm = {
  mode: 'string',
  connectionString: '',
  host: '',
  port: String(DEFAULT_MSSQL_PORT),
  database: '',
  user: '',
  password: '',
  trustCertificate: false,
  caCertificate: '',
};

const URL_SCHEME = /^(?:jdbc:)?(?:mssql|sqlserver):\/\//i;
const OTHER_SCHEME = /^[a-z][a-z0-9+.:-]*:\/\//i;

/** The port as a number: the default when empty, null when it is not a port. */
export function parseMssqlPort(raw: string): number | null {
  const text = raw.trim();
  if (text === '') return DEFAULT_MSSQL_PORT;
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
}

/** Why the form cannot be tested yet; empty when it can. */
export function mssqlConnectionProblem(form: MssqlForm): string {
  if (new TextEncoder().encode(form.caCertificate).length > MAX_CA_BYTES) return 'The CA certificate is larger than 16 KB.';
  if (form.mode === 'string') {
    const raw = form.connectionString.trim();
    if (!raw) return 'Enter the source connection.';
    if (!URL_SCHEME.test(raw) && (OTHER_SCHEME.test(raw) || !raw.includes('='))) {
      return 'The connection string must start with mssql:// or sqlserver://, or be Server=...;Database=...';
    }
    // A string without a database is allowed: the test then lists the databases on the server to pick one.
    return '';
  }
  if (!form.host.trim() || !form.user.trim()) return 'Enter the source connection.';
  if (form.host.includes('\\')) return 'Give the port of the SQL Server instance instead of its instance name.';
  if (parseMssqlPort(form.port) == null) return 'The port must be a number from 1 to 65535.';
  return '';
}

/** The database a request names (the string's, a pick next to it, or the field); empty lists the server's databases. */
export function mssqlDatabaseOf(form: MssqlForm): string {
  if (form.mode === 'string') return parseConnectionString(form.connectionString)?.database || form.database.trim();
  return form.database.trim();
}

/**
 * The connection part of a request: the connection string OR the separate fields, never both. A database picked from
 * the server's list goes next to a string that names none.
 */
export function mssqlConnectionInput(form: MssqlForm): MssqlConnectionInput {
  const picked = form.database.trim();
  const out: MssqlConnectionInput =
    form.mode === 'string'
      ? {
          connectionString: form.connectionString.trim(),
          ...(picked && !parseConnectionString(form.connectionString)?.database ? { database: picked } : {}),
        }
      : {
          host: form.host.trim(),
          port: parseMssqlPort(form.port) ?? DEFAULT_MSSQL_PORT,
          database: form.database.trim(),
          user: form.user.trim(),
          ...(form.password !== '' ? { password: form.password } : {}),
        };
  if (form.trustCertificate) out.trustCertificate = true;
  const ca = form.caCertificate.trim();
  if (ca) out.caCertificate = ca;
  return out;
}

export function mssqlImportBody(
  form: MssqlForm,
  opts: { teamId: string; name: string; tables?: string[]; schemaChoice: SchemaObjectChoice },
): MssqlImportRequest {
  return {
    ...mssqlConnectionInput(form),
    teamId: opts.teamId,
    name: opts.name,
    ...(opts.tables ? { tables: opts.tables } : {}),
    includeIndexes: opts.schemaChoice.indexes !== false,
    includeForeignKeys: opts.schemaChoice.foreignKeys !== false,
  };
}

interface ParsedConnection {
  user: string;
  /** Every spelling of the password in the text (as written and decoded). */
  passwords: string[];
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

/** `Key=Value;Key={value;with;semicolons}` with the keys lower-cased and their spaces dropped; null when unreadable. */
function keyValues(text: string): Map<string, string> | null {
  const out = new Map<string, string>();
  let i = 0;
  while (i < text.length) {
    while (i < text.length && (text[i] === ';' || text[i] === ' ')) i++;
    if (i >= text.length) break;
    const eq = text.indexOf('=', i);
    if (eq < 0) return null;
    const key = text.slice(i, eq).replace(/\s+/g, '').toLowerCase();
    i = eq + 1;
    while (i < text.length && text[i] === ' ') i++;
    let value = '';
    const open = text[i];
    if (open === '{' || open === '"' || open === "'") {
      const close = open === '{' ? '}' : open;
      i++;
      for (;;) {
        if (i >= text.length) return null;
        if (text[i] === close && text[i + 1] === close) {
          value += close;
          i += 2;
        } else if (text[i] === close) {
          i++;
          break;
        } else {
          value += text[i++];
        }
      }
      while (i < text.length && text[i] !== ';') i++;
    } else {
      const end = text.indexOf(';', i);
      value = (end < 0 ? text.slice(i) : text.slice(i, end)).trim();
      i = end < 0 ? text.length : end;
    }
    out.set(key, value);
  }
  return out;
}

const first = (m: Map<string, string>, keys: string[]) => keys.map((k) => m.get(k)).find((v) => v !== undefined) ?? '';

function hostPort(raw: string, separator: ',' | ':'): { host: string; port: number } | null {
  const s = raw.trim().replace(/^tcp:/i, '');
  if (!s) return null;
  let host = s;
  let port = '';
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end < 0) return null;
    host = s.slice(1, end);
    port = s.slice(end + 2);
  } else {
    const at = s.lastIndexOf(separator);
    if (at >= 0 && !(separator === ':' && s.indexOf(':') !== at)) {
      host = s.slice(0, at);
      port = s.slice(at + 1);
    }
  }
  const n = port === '' ? DEFAULT_MSSQL_PORT : /^\d{1,5}$/.test(port) ? Number(port) : NaN;
  return Number.isFinite(n) ? { host, port: n } : null;
}

/** The parts of a connection string in any of the three forms, or null when it cannot be read safely. */
function parseConnectionString(raw: string): ParsedConnection | null {
  const text = raw.trim();
  const jdbc = /^(?:jdbc:)?sqlserver:\/\/([^/?#;]*)(?:;([\s\S]*))?$/i.exec(text);
  if (jdbc && (jdbc[2] !== undefined || /^jdbc:/i.test(text))) {
    const kv = keyValues(jdbc[2] ?? '');
    const hp = hostPort(jdbc[1], ':');
    if (!kv || !hp) return null;
    const pw = first(kv, ['password']);
    return { ...hp, user: first(kv, ['user', 'username', 'userid']), passwords: [pw], database: first(kv, ['databasename', 'database']) };
  }
  const url = /^(?:mssql|sqlserver):\/\/([^/?#]*)(?:\/([^?#]*))?(?:\?([^#]*))?/i.exec(text);
  if (url) {
    const authority = url[1];
    const at = authority.lastIndexOf('@');
    // A password with an unencoded "/" or "?" moves the credentials out of the authority: do not guess.
    if (at < 0 && text.includes('@')) return null;
    const userinfo = at >= 0 ? authority.slice(0, at) : '';
    const hp = hostPort(decode(at >= 0 ? authority.slice(at + 1) : authority), ':');
    if (!hp) return null;
    const colon = userinfo.indexOf(':');
    const rawPassword = colon >= 0 ? userinfo.slice(colon + 1) : '';
    const params = new URLSearchParams(url[3] ?? '');
    const param = (...keys: string[]) => {
      for (const [k, v] of params) if (keys.includes(k.toLowerCase())) return v;
      return '';
    };
    return {
      ...hp,
      user: decode(colon >= 0 ? userinfo.slice(0, colon) : userinfo) || param('user', 'userid', 'username'),
      passwords: [rawPassword, decode(rawPassword), param('password')],
      database: decode(url[2] ?? '') || param('database', 'databasename', 'initialcatalog'),
    };
  }
  if (OTHER_SCHEME.test(text) || !text.includes('=')) return null;
  const kv = keyValues(text);
  if (!kv) return null;
  const hp = hostPort(first(kv, ['server', 'datasource', 'address', 'addr', 'networkaddress']), ',');
  if (!hp) return null;
  return {
    ...hp,
    user: first(kv, ['userid', 'uid', 'user', 'username']),
    passwords: [first(kv, ['password', 'pwd'])],
    database: first(kv, ['initialcatalog', 'database']),
  };
}

function displayOf(p: { user: string; host: string; port: number; database: string }): string {
  const host = p.host.includes(':') ? `[${p.host}]` : p.host;
  return `${p.user ? `${p.user}@` : ''}${host}:${p.port}${p.database ? `/${p.database}` : ''}`;
}

/** `user@host:port/database`, built from the parsed parts (never by cutting the password out of the text). */
export function mssqlConnectionDisplay(form: MssqlForm): string {
  if (form.mode === 'string') {
    const parsed = parseConnectionString(form.connectionString);
    return parsed ? displayOf({ ...parsed, database: parsed.database || form.database.trim() }) : '';
  }
  if (!form.host.trim()) return '';
  return displayOf({
    user: form.user.trim(),
    host: form.host.trim(),
    port: parseMssqlPort(form.port) ?? DEFAULT_MSSQL_PORT,
    database: form.database.trim(),
  });
}

/** Everything the console must never print for this form: the string, the password as typed and as encoded. */
export function mssqlConnectionSecrets(form: MssqlForm): string[] {
  const out: string[] = [form.connectionString.trim(), form.password];
  const parsed = parseConnectionString(form.connectionString);
  if (parsed) out.push(...parsed.passwords);
  return [...new Set(out.filter((s) => s.trim() !== ''))];
}

const n = (v: number) => v.toLocaleString('en-US');
const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** Console lines for a tested connection. */
export function mssqlValidationLines(result: MssqlValidateResult): ConsoleEntry[] {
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

/** The plan written when a SQL Server run starts. */
export function mssqlPlanLines(opts: {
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
    { level: 'info', text: `Source: ${opts.version || 'SQL Server'}${opts.display ? ` at ${opts.display}` : ''} (read only)` },
    { level: 'info', text: `Target: new project "${opts.targetName}" with a relational database (PostgreSQL)` },
  ];
  const sum = opts.selection;
  const rows = sum.rowsUnknown === sum.tables ? '' : `, about ${n(sum.rows)} rows${sum.rowsUnknown ? ` (${sum.rowsUnknown} not counted)` : ''}`;
  out.push({ level: 'info', text: `Tables: ${sum.tables} of ${opts.tableTotal} selected${rows}` });
  out.push({ level: 'info', text: 'Every table lands in the public schema; a name two schemas share becomes schema_table.' });
  out.push({ level: 'info', text: 'Column types are converted by the published SQL Server to PostgreSQL mapping; a type it does not know becomes text, with a warning.' });
  out.push(...schemaPlanLines(sum));
  for (const cut of opts.cuts.slice(0, 20)) {
    out.push({ level: 'warn', text: `Foreign key ${cut.from} → ${cut.to} will be left out: ${cut.to} is not selected` });
  }
  if (opts.trusted) out.push({ level: 'warn', text: 'The server certificate is not verified for this connection.' });
  out.push({ level: 'info', text: 'Users, logins and files are not part of a SQL Server migration.' });
  return out;
}

/** The report of a SQL Server run: the same lines as a PostgreSQL run. */
export const mssqlResultLines = postgresResultLines;

/** The read-only login the pane suggests (run the first line in master, the rest in the database). */
export const MSSQL_READ_ONLY_USER =
  "CREATE LOGIN basefyio_reader WITH PASSWORD = '…';\n-- in your database:\nCREATE USER basefyio_reader FOR LOGIN basefyio_reader;\nALTER ROLE db_datareader ADD MEMBER basefyio_reader;\nGRANT VIEW DEFINITION TO basefyio_reader;";

/**
 * The PocketBase source on the migration screen: the connection form (the server URL and a superuser login or an API
 * token), the request bodies built from it, the address the console may show (never the password or the token), and
 * the console lines for the validation and the plan. The report reads as the PostgreSQL one.
 *
 * A PocketBase source lands in a relational database: no proposal step. Every base and auth collection becomes a
 * table in `public`, picked like the tables of the other relational sources. The server checks the URL itself; the
 * checks here only explain an obvious mistake before anything is sent.
 */
import type { ConsoleEntry } from './migration-console';
import { schemaPlanLines } from './migration-console';
import type { CutReference, SelectionSummary, SchemaObjectChoice } from './migration-tables';
import type { PocketbaseConnectionInput, PocketbaseImportRequest, PocketbaseValidateResult } from './types';
import { formatBytes, notMigratedLines } from './firestore-migration';
import { MAX_CA_BYTES, postgresResultLines } from './postgres-migration';

/** What the person typed. Held in memory only; the password and the token are secrets. */
export interface PocketbaseForm {
  url: string;
  /** Sign in as a superuser, or send an API token (a superuser auth token). */
  mode: 'password' | 'token';
  email: string;
  password: string;
  token: string;
  trustCertificate: boolean;
  caCertificate: string;
}

export const EMPTY_POCKETBASE_FORM: PocketbaseForm = {
  url: '',
  mode: 'password',
  email: '',
  password: '',
  token: '',
  trustCertificate: false,
  caCertificate: '',
};

const MAX_URL_LENGTH = 512;

/** The URL as typed, or null when it is not an https:// address without credentials, query or fragment. */
function parseUrl(raw: string): URL | null {
  const text = raw.trim();
  if (!/^https:\/\//i.test(text) || text.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(text);
    if (url.username || url.password || url.search || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

/** Why the form cannot be tested yet; empty when it can. */
export function pocketbaseConnectionProblem(form: PocketbaseForm): string {
  if (new TextEncoder().encode(form.caCertificate).length > MAX_CA_BYTES) return 'The CA certificate is larger than 16 KB.';
  const raw = form.url.trim();
  if (!raw) return 'Enter the PocketBase URL.';
  if (/^http:\/\//i.test(raw)) return 'The PocketBase URL must use https://.';
  if (!parseUrl(raw)) return 'Enter the PocketBase URL as https://host, without a login, query or #fragment.';
  if (form.mode === 'token') return form.token.trim() ? '' : 'Enter the API token.';
  if (!form.email.trim() || form.password === '') return 'Enter the superuser email and password.';
  return '';
}

/** The connection part of a request: the email and password OR the token, never both. */
export function pocketbaseConnectionInput(form: PocketbaseForm): PocketbaseConnectionInput {
  const out: PocketbaseConnectionInput =
    form.mode === 'token'
      ? { url: form.url.trim(), token: form.token.trim() }
      : { url: form.url.trim(), email: form.email.trim(), password: form.password };
  if (form.trustCertificate) out.trustCertificate = true;
  const ca = form.caCertificate.trim();
  if (ca) out.caCertificate = ca;
  return out;
}

export function pocketbaseImportBody(
  form: PocketbaseForm,
  opts: { teamId: string; name: string; tables?: string[]; schemaChoice: SchemaObjectChoice },
): PocketbaseImportRequest {
  return {
    ...pocketbaseConnectionInput(form),
    teamId: opts.teamId,
    name: opts.name,
    ...(opts.tables ? { tables: opts.tables } : {}),
    includeIndexes: opts.schemaChoice.indexes !== false,
    includeForeignKeys: opts.schemaChoice.foreignKeys !== false,
  };
}

/** `email@host/path` (or `host/path` with a token), built from the parsed URL; never the password or the token. */
export function pocketbaseConnectionDisplay(form: PocketbaseForm): string {
  const url = parseUrl(form.url);
  if (!url) return '';
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '');
  const who = form.mode === 'password' && form.email.trim() ? `${form.email.trim()}@` : '';
  return `${who}${url.host}${path}`;
}

/** Everything the console must never print for this form. */
export function pocketbaseConnectionSecrets(form: PocketbaseForm): string[] {
  return [...new Set([form.password, form.token.trim()].filter((s) => s.trim() !== ''))];
}

const n = (v: number) => v.toLocaleString('en-US');
const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** Console lines for a tested connection. */
export function pocketbaseValidationLines(result: PocketbaseValidateResult): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    { level: 'success', text: `Connected to ${result.user}@${result.host}: ${result.version}` },
    result.tls.verified
      ? { level: 'info', text: 'The connection is encrypted and the server certificate was verified' }
      : { level: 'warn', text: 'The connection is encrypted, but the server certificate was not verified (trusted by your choice)' },
  ];
  const rows = result.estimatedRows != null ? `, about ${n(result.estimatedRows)} records` : '';
  const size = result.sizeBytes != null ? `; about ${formatBytes(result.sizeBytes)} of record data` : '';
  out.push({ level: 'info', text: `${n(result.tableCount)} ${plural(result.tableCount, 'collection', 'collections')} to copy${rows}${size}` });
  if (result.tooLarge && result.sizeBytes != null && result.maxSourceBytes != null) {
    out.push({
      level: 'warn',
      text: `The data is about ${formatBytes(result.sizeBytes)}, above the limit of ${formatBytes(result.maxSourceBytes)}. Pick fewer collections: Start checks the picked collections against the limit.`,
    });
  }
  if (result.writeWarning) out.push({ level: 'warn', text: result.writeWarning });
  for (const w of result.warnings) out.push({ level: 'warn', text: w });
  out.push(...notMigratedLines(result.notMigrated));
  return out;
}

/** The plan written when a PocketBase run starts. */
export function pocketbasePlanLines(opts: {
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
    { level: 'info', text: `Source: ${opts.version || 'PocketBase'}${opts.display ? ` at ${opts.display}` : ''} (read only)` },
    { level: 'info', text: `Target: new project "${opts.targetName}" with a relational database (PostgreSQL)` },
  ];
  const sum = opts.selection;
  const rows = sum.rowsUnknown === sum.tables ? '' : `, about ${n(sum.rows)} records${sum.rowsUnknown ? ` (${sum.rowsUnknown} not counted)` : ''}`;
  out.push({ level: 'info', text: `Collections: ${sum.tables} of ${opts.tableTotal} selected${rows}` });
  out.push({ level: 'info', text: 'Every collection becomes a table in the public schema; the record id is its text primary key.' });
  out.push({
    level: 'info',
    text: 'Field types are converted by the published PocketBase to PostgreSQL mapping; a single relation becomes a foreign key when its collection is copied too.',
  });
  out.push(...schemaPlanLines(sum));
  for (const cut of opts.cuts.slice(0, 20)) {
    out.push({ level: 'warn', text: `Foreign key ${cut.from} → ${cut.to} will be left out: ${cut.to} is not selected` });
  }
  if (opts.trusted) out.push({ level: 'warn', text: 'The server certificate is not verified for this connection.' });
  out.push({
    level: 'info',
    text: 'Superusers, passwords and tokens, uploaded files (file fields keep the file names), view collections and API rules are not part of a PocketBase migration.',
  });
  return out;
}

/** The report of a PocketBase run: the same lines as a PostgreSQL run. */
export const pocketbaseResultLines = postgresResultLines;

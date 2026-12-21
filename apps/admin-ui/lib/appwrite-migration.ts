/**
 * The Appwrite source on the migration screen: the connection form (the endpoint, the project ID, an API key and,
 * optionally, one database ID), the request bodies built from it, the address the console may show (never the key),
 * and the console lines for the validation and the plan. The report reads as the PostgreSQL one.
 *
 * An Appwrite source lands in a relational database: no proposal step. Every collection becomes a table in `public`,
 * picked like the tables of the other relational sources. The server checks every value itself; the checks here only
 * explain an obvious mistake before anything is sent.
 */
import type { ConsoleEntry } from './migration-console';
import { schemaPlanLines } from './migration-console';
import type { CutReference, SelectionSummary, SchemaObjectChoice } from './migration-tables';
import type { AppwriteConnectionInput, AppwriteImportRequest, AppwriteValidateResult } from './types';
import { formatBytes, notMigratedLines } from './firestore-migration';
import { MAX_CA_BYTES, postgresResultLines } from './postgres-migration';

/** What the person typed. Held in memory only; the API key is a secret. */
export interface AppwriteForm {
  endpoint: string;
  projectId: string;
  apiKey: string;
  /** Empty: every database of the project. */
  databaseId: string;
  trustCertificate: boolean;
  caCertificate: string;
}

export const EMPTY_APPWRITE_FORM: AppwriteForm = {
  endpoint: 'https://cloud.appwrite.io/v1',
  projectId: '',
  apiKey: '',
  databaseId: '',
  trustCertificate: false,
  caCertificate: '',
};

const MAX_URL_LENGTH = 512;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;

function parseEndpoint(raw: string): URL | null {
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
export function appwriteConnectionProblem(form: AppwriteForm): string {
  if (new TextEncoder().encode(form.caCertificate).length > MAX_CA_BYTES) return 'The CA certificate is larger than 16 KB.';
  const raw = form.endpoint.trim();
  if (!raw) return 'Enter the Appwrite endpoint.';
  if (/^http:\/\//i.test(raw)) return 'The Appwrite endpoint must use https://.';
  if (!parseEndpoint(raw)) return 'Enter the endpoint as https://host/v1, without a login, query or #fragment.';
  if (!form.projectId.trim()) return 'Enter the project ID.';
  if (!ID_RE.test(form.projectId.trim())) return 'The project ID is up to 36 letters, digits, ".", "-" or "_".';
  if (!form.apiKey.trim()) return 'Enter an API key of the project.';
  if (form.databaseId.trim() && !ID_RE.test(form.databaseId.trim())) return 'The database ID is up to 36 letters, digits, ".", "-" or "_".';
  return '';
}

export function appwriteConnectionInput(form: AppwriteForm): AppwriteConnectionInput {
  const out: AppwriteConnectionInput = { endpoint: form.endpoint.trim(), projectId: form.projectId.trim(), apiKey: form.apiKey.trim() };
  if (form.databaseId.trim()) out.databaseId = form.databaseId.trim();
  if (form.trustCertificate) out.trustCertificate = true;
  const ca = form.caCertificate.trim();
  if (ca) out.caCertificate = ca;
  return out;
}

export function appwriteImportBody(
  form: AppwriteForm,
  opts: { teamId: string; name: string; tables?: string[]; schemaChoice: SchemaObjectChoice },
): AppwriteImportRequest {
  return {
    ...appwriteConnectionInput(form),
    teamId: opts.teamId,
    name: opts.name,
    ...(opts.tables ? { tables: opts.tables } : {}),
    includeIndexes: opts.schemaChoice.indexes !== false,
    includeForeignKeys: opts.schemaChoice.foreignKeys !== false,
  };
}

/** `project@host[/prefix][/database]`, built from the parsed endpoint; never the key. */
export function appwriteConnectionDisplay(form: AppwriteForm): string {
  const url = parseEndpoint(form.endpoint);
  if (!url) return '';
  const path = url.pathname.replace(/\/+$/, '').replace(/\/v1$/i, '');
  const project = form.projectId.trim();
  const database = form.databaseId.trim();
  return `${project ? `${project}@` : ''}${url.host}${path}${database ? `/${database}` : ''}`;
}

/** Everything the console must never print for this form. */
export function appwriteConnectionSecrets(form: AppwriteForm): string[] {
  const key = form.apiKey.trim();
  return key ? [key] : [];
}

const n = (v: number) => v.toLocaleString('en-US');
const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** Console lines for a tested connection. */
export function appwriteValidationLines(result: AppwriteValidateResult): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    { level: 'success', text: `Connected to project ${result.user} at ${result.host}: ${result.version}` },
    result.tls.verified
      ? { level: 'info', text: 'The connection is encrypted and the server certificate was verified' }
      : { level: 'warn', text: 'The connection is encrypted, but the server certificate was not verified (trusted by your choice)' },
  ];
  const rows = result.estimatedRows != null ? `, about ${n(result.estimatedRows)} documents` : '';
  const size = result.sizeBytes != null ? `; about ${formatBytes(result.sizeBytes)} of document data` : '';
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

/** The plan written when an Appwrite run starts. */
export function appwritePlanLines(opts: {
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
    { level: 'info', text: `Source: ${opts.version || 'Appwrite'}${opts.display ? ` at ${opts.display}` : ''} (read only)` },
    { level: 'info', text: `Target: new project "${opts.targetName}" with a relational database (PostgreSQL)` },
  ];
  const sum = opts.selection;
  const rows = sum.rowsUnknown === sum.tables ? '' : `, about ${n(sum.rows)} documents${sum.rowsUnknown ? ` (${sum.rowsUnknown} not counted)` : ''}`;
  out.push({ level: 'info', text: `Collections: ${sum.tables} of ${opts.tableTotal} selected${rows}` });
  out.push({ level: 'info', text: 'Every collection becomes a table in the public schema; the document $id is its text primary key.' });
  out.push({
    level: 'info',
    text: 'Attribute types are converted by the published Appwrite to PostgreSQL mapping; a relationship to one document becomes a foreign key when its collection is copied too.',
  });
  out.push(...schemaPlanLines(sum));
  for (const cut of opts.cuts.slice(0, 20)) {
    out.push({ level: 'warn', text: `Foreign key ${cut.from} → ${cut.to} will be left out: ${cut.to} is not selected` });
  }
  if (opts.trusted) out.push({ level: 'warn', text: 'The server certificate is not verified for this connection.' });
  out.push({
    level: 'info',
    text: 'Users, teams, storage buckets and files, functions, messaging and permissions are not part of an Appwrite migration.',
  });
  return out;
}

/** The report of an Appwrite run: the same lines as a PostgreSQL run. */
export const appwriteResultLines = postgresResultLines;

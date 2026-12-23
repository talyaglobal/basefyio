/**
 * The Appwrite source on the migration screen: the connection form (the endpoint, the project ID, an API key and,
 * optionally, one database ID), the request bodies built from it, the address the console may show (never the key),
 * and the console lines for the validation and the plan. The report reads as the PostgreSQL one.
 *
 * An Appwrite source lands in a relational database: no proposal step. Every collection becomes a table in `public`,
 * picked like the tables of the other relational sources. The server checks every value itself; the checks here only
 * explain an obvious mistake before anything is sent.
 */
import type { Translator } from '@/lib/i18n/translator';
import type { ConsoleEntry, ConsoleTranslator } from './migration-console';
import { certificateLine, cutReferenceLines, knownFigures, pickedTablesLine, schemaPlanLines } from './migration-console';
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
export function appwriteConnectionProblem(form: AppwriteForm, t: Translator<'migrationScreen.problems'>): string {
  if (new TextEncoder().encode(form.caCertificate).length > MAX_CA_BYTES) return t('caTooLarge');
  const raw = form.endpoint.trim();
  if (!raw) return t('appwriteEndpoint');
  if (/^http:\/\//i.test(raw)) return t('appwriteHttps');
  if (!parseEndpoint(raw)) return t('appwriteEndpointForm');
  if (!form.projectId.trim()) return t('appwriteProject');
  if (!ID_RE.test(form.projectId.trim())) return t('appwriteProjectForm');
  if (!form.apiKey.trim()) return t('appwriteKey');
  if (form.databaseId.trim() && !ID_RE.test(form.databaseId.trim())) return t('appwriteDatabaseForm');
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


/** Console lines for a tested connection. */
export function appwriteValidationLines(result: AppwriteValidateResult, t: ConsoleTranslator): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    { level: 'success', text: t('connected.appwrite', { project: result.user, host: result.host, version: result.version }) },
    certificateLine(result.tls.verified, t),
    {
      level: 'info',
      text: t('contents.appwrite', {
        known: knownFigures(result.estimatedRows, result.sizeBytes),
        count: result.tableCount,
        rows: result.estimatedRows ?? 0,
        size: result.sizeBytes != null ? formatBytes(result.sizeBytes) : '',
      }),
    },
  ];
  if (result.tooLarge && result.sizeBytes != null && result.maxSourceBytes != null) {
    out.push({
      level: 'warn',
      text: t('tooLarge.collections', { size: formatBytes(result.sizeBytes), limit: formatBytes(result.maxSourceBytes) }),
    });
  }
  if (result.writeWarning) out.push({ level: 'warn', text: result.writeWarning });
  for (const w of result.warnings) out.push({ level: 'warn', text: w });
  out.push(...notMigratedLines(result.notMigrated, t));
  return out;
}

/** The plan written when an Appwrite run starts. */
export function appwritePlanLines(
  opts: {
    display: string;
    version?: string;
    targetName: string;
    selection: SelectionSummary;
    tableTotal: number;
    cuts: readonly CutReference[];
    trusted: boolean;
  },
  t: ConsoleTranslator,
): ConsoleEntry[] {
  const product = opts.version || 'Appwrite';
  const out: ConsoleEntry[] = [
    { level: 'step', text: t('plan.title') },
    { level: 'info', text: opts.display ? t('plan.sourceAt', { product, address: opts.display }) : t('plan.source', { product }) },
    { level: 'info', text: t('plan.targetRelational', { name: opts.targetName }) },
    pickedTablesLine(opts.selection, opts.tableTotal, 'plan.appwriteCollections', t),
    { level: 'info', text: t('plan.layoutAppwrite') },
    { level: 'info', text: t('plan.typesAppwrite') },
    ...schemaPlanLines(opts.selection, t),
    ...cutReferenceLines(opts.cuts, t),
  ];
  if (opts.trusted) out.push({ level: 'warn', text: t('plan.certificateNotVerified') });
  out.push({ level: 'info', text: t('plan.notPartAppwrite') });
  return out;
}

/** The report of an Appwrite run: the same lines as a PostgreSQL run. */
export const appwriteResultLines = postgresResultLines;

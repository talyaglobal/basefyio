/**
 * The PocketBase source on the migration screen: the connection form (the server URL and a superuser login or an API
 * token), the request bodies built from it, the address the console may show (never the password or the token), and
 * the console lines for the validation and the plan. The report reads as the PostgreSQL one.
 *
 * A PocketBase source lands in a relational database: no proposal step. Every base and auth collection becomes a
 * table in `public`, picked like the tables of the other relational sources. The server checks the URL itself; the
 * checks here only explain an obvious mistake before anything is sent.
 */
import type { Translator } from '@/lib/i18n/translator';
import type { ConsoleEntry, ConsoleTranslator } from './migration-console';
import { certificateLine, cutReferenceLines, knownFigures, pickedTablesLine, schemaPlanLines } from './migration-console';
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
export function pocketbaseConnectionProblem(form: PocketbaseForm, t: Translator<'migrationScreen.problems'>): string {
  if (new TextEncoder().encode(form.caCertificate).length > MAX_CA_BYTES) return t('caTooLarge');
  const raw = form.url.trim();
  if (!raw) return t('pocketbaseUrl');
  if (/^http:\/\//i.test(raw)) return t('pocketbaseHttps');
  if (!parseUrl(raw)) return t('pocketbaseUrlForm');
  if (form.mode === 'token') return form.token.trim() ? '' : t('pocketbaseToken');
  if (!form.email.trim() || form.password === '') return t('pocketbaseLogin');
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


/** Console lines for a tested connection. */
export function pocketbaseValidationLines(result: PocketbaseValidateResult, t: ConsoleTranslator): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    { level: 'success', text: t('connected.server', { address: `${result.user}@${result.host}`, version: result.version }) },
    certificateLine(result.tls.verified, t),
    {
      level: 'info',
      text: t('contents.pocketbase', {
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

/** The plan written when a PocketBase run starts. */
export function pocketbasePlanLines(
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
  const product = opts.version || 'PocketBase';
  const out: ConsoleEntry[] = [
    { level: 'step', text: t('plan.title') },
    { level: 'info', text: opts.display ? t('plan.sourceAt', { product, address: opts.display }) : t('plan.source', { product }) },
    { level: 'info', text: t('plan.targetRelational', { name: opts.targetName }) },
    pickedTablesLine(opts.selection, opts.tableTotal, 'plan.pocketbaseCollections', t),
    { level: 'info', text: t('plan.layoutPocketbase') },
    { level: 'info', text: t('plan.typesPocketbase') },
    ...schemaPlanLines(opts.selection, t),
    ...cutReferenceLines(opts.cuts, t),
  ];
  if (opts.trusted) out.push({ level: 'warn', text: t('plan.certificateNotVerified') });
  out.push({ level: 'info', text: t('plan.notPartPocketbase') });
  return out;
}

/** The report of a PocketBase run: the same lines as a PostgreSQL run. */
export const pocketbaseResultLines = postgresResultLines;

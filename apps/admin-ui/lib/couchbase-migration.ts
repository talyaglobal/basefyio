/**
 * The Couchbase source on the migration screen (Couchbase Server 7.0 or newer, and Capella): the connection form
 * (held in memory only, never stored), the request bodies built from it, the `user@host:port/bucket` text the console
 * may show (never the password), and the console lines for the validation, the plan and the report. Like the other
 * document sources it has a proposal step: the collections and their mapping are approved before Start.
 *
 * The connection string carries hosts only (a couchbases:// string has no password in it); the user name and the
 * password are their own fields.
 */
import type { Translator } from '@/lib/i18n/translator';
import { knownFigures, type ConsoleEntry, type ConsoleTranslator } from './migration-console';
import type { CouchbaseConnectionInput, CouchbaseImportRequest, CouchbaseValidateResult, ImportProgressData, MigrationProposal } from './types';
import { documentPlanLines, firestoreResultLines, formatBytes, notMigratedLines, type ProposalSummary } from './firestore-migration';

export const MAX_COUCHBASE_CA_BYTES = 16 * 1024;
export const MAX_COUCHBASE_CONNECTION_STRING = 2048;
/** The cluster's Query service over TLS: the only port the migration reads through. */
export const COUCHBASE_QUERY_TLS_PORT = 18093;

export interface CouchbaseForm {
  mode: 'string' | 'host';
  /** couchbases://host1,host2 (Capella shows one name: its DNS SRV record lists the nodes). */
  connectionString: string;
  host: string;
  port: string;
  bucket: string;
  username: string;
  /** A secret. */
  password: string;
  trustCertificate: boolean;
  caCertificate: string;
}

export const EMPTY_COUCHBASE_FORM: CouchbaseForm = {
  mode: 'string',
  connectionString: '',
  host: '',
  port: String(COUCHBASE_QUERY_TLS_PORT),
  bucket: '',
  username: '',
  password: '',
  trustCertificate: false,
  caCertificate: '',
};

const BUCKET_RE = /^[A-Za-z0-9._%-]{1,100}$/;

export function parseCouchbasePort(raw: string): number | null {
  const text = raw.trim();
  if (text === '') return COUCHBASE_QUERY_TLS_PORT;
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
}

/** The hosts of a couchbases:// string, or null when it cannot be read. */
function hostsOf(raw: string): string[] | null {
  const m = /^couchbases:\/\/([^/?#]*)/i.exec(raw.trim());
  if (!m || m[1].includes('@')) return null;
  const hosts = m[1].split(',').map((h) => h.trim()).filter(Boolean);
  return hosts.length ? hosts : null;
}

/** Why the form cannot be tested yet; empty when it can. */
export function couchbaseConnectionProblem(form: CouchbaseForm, t: Translator<'migrationScreen.problems'>): string {
  if (new TextEncoder().encode(form.caCertificate).length > MAX_COUCHBASE_CA_BYTES) return t('caTooLarge');
  if (form.mode === 'string') {
    const raw = form.connectionString.trim();
    if (!raw) return t('connectionString');
    if (raw.length > MAX_COUCHBASE_CONNECTION_STRING) return t('couchbaseTooLong');
    if (/^couchbase:\/\//i.test(raw)) return t('couchbaseTls');
    if (!/^couchbases:\/\//i.test(raw)) return t('couchbaseScheme');
    if (raw.includes('@')) return t('couchbaseCredentials');
    if (!hostsOf(raw)) return t('couchbaseNoHost');
  } else {
    if (!form.host.trim()) return t('couchbaseHost');
    if (parseCouchbasePort(form.port) == null) return t('port');
  }
  // No bucket: the test lists the buckets on the cluster to pick one.
  if (form.bucket.trim() && !BUCKET_RE.test(form.bucket.trim())) return t('couchbaseBucket');
  if (!form.username.trim()) return t('couchbaseUser');
  return '';
}

/** The connection part of a request: the string OR the host and port, never both. */
export function couchbaseConnectionInput(form: CouchbaseForm): CouchbaseConnectionInput {
  const out: CouchbaseConnectionInput = {
    ...(form.mode === 'string'
      ? { connectionString: form.connectionString.trim() }
      : { host: form.host.trim(), port: parseCouchbasePort(form.port) ?? COUCHBASE_QUERY_TLS_PORT }),
    ...(form.bucket.trim() ? { bucket: form.bucket.trim() } : {}),
    username: form.username.trim(),
    password: form.password,
  };
  if (form.trustCertificate) out.trustCertificate = true;
  const ca = form.caCertificate.trim();
  if (ca) out.caCertificate = ca;
  return out;
}

export function couchbaseImportBody(form: CouchbaseForm, opts: { teamId: string; name: string; proposal: MigrationProposal }): CouchbaseImportRequest {
  return { ...couchbaseConnectionInput(form), teamId: opts.teamId, name: opts.name, proposal: opts.proposal };
}

/** `user@host:port/bucket`, the only form of the connection the console shows. Empty when there is no host yet. */
export function couchbaseConnectionDisplay(form: CouchbaseForm): string {
  const hosts = form.mode === 'string' ? hostsOf(form.connectionString) : form.host.trim() ? [form.host.trim()] : null;
  if (!hosts) return '';
  const port = form.mode === 'string' ? COUCHBASE_QUERY_TLS_PORT : (parseCouchbasePort(form.port) ?? COUCHBASE_QUERY_TLS_PORT);
  const user = form.username.trim();
  const bucket = form.bucket.trim();
  return `${user ? `${user}@` : ''}${hosts[0]}${hosts.length > 1 ? ` +${hosts.length - 1}` : ''}:${port}${bucket ? `/${bucket}` : ''}`;
}

/** Everything the console must never print for this form: the password. */
export function couchbaseConnectionSecrets(form: CouchbaseForm): string[] {
  return form.password.trim() !== '' ? [form.password] : [];
}

/** Console lines for a tested connection. */
export function couchbaseValidationLines(result: CouchbaseValidateResult, t: ConsoleTranslator): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    {
      level: 'success',
      text: t('connected.server', { address: `${result.user}@${result.host}/${result.bucket}`, version: result.version }),
    },
    result.tls.verified
      ? { level: 'info', text: t('connected.clusterVerified') }
      : { level: 'warn', text: t('connected.clusterTrusted') },
    {
      level: 'info',
      text: t('contents.couchbase', {
        known: knownFigures(result.estimatedDocuments, result.sizeBytes),
        count: result.collectionCount,
        rows: result.estimatedDocuments ?? 0,
        size: result.sizeBytes != null ? formatBytes(result.sizeBytes) : '',
      }),
    },
  ];
  if (result.tooLarge && result.sizeBytes != null && result.maxSourceBytes != null) {
    out.push({
      level: 'warn',
      text: t('tooLarge.couchbase', { size: formatBytes(result.sizeBytes), limit: formatBytes(result.maxSourceBytes) }),
    });
  }
  if (result.writeWarning) out.push({ level: 'warn', text: result.writeWarning });
  for (const w of result.warnings) out.push({ level: 'warn', text: w });
  out.push(...notMigratedLines(result.proposal.notMigrated, t));
  out.push({ level: 'info', text: t('reviewProposal') });
  return out;
}

/** The plan written when a Couchbase run starts. */
export function couchbasePlanLines(
  opts: {
    display: string;
    version?: string;
    targetName: string;
    proposal: MigrationProposal;
    summary: ProposalSummary;
    trusted: boolean;
  },
  t: ConsoleTranslator,
): ConsoleEntry[] {
  const product = opts.version || 'Couchbase Server';
  const out: ConsoleEntry[] = [
    { level: 'step', text: t('plan.title') },
    { level: 'info', text: opts.display ? t('plan.sourceAt', { product, address: opts.display }) : t('plan.source', { product }) },
    ...documentPlanLines(opts, t),
    { level: 'info', text: t('plan.documentKeys') },
  ];
  if (opts.trusted) out.push({ level: 'warn', text: t('plan.clusterNotVerified') });
  out.push({ level: 'warn', text: t('plan.couchbaseUsers') });
  return out;
}

/** The report of a Couchbase run as console lines (the document-source report). */
export function couchbaseResultLines(progress: ImportProgressData, t: ConsoleTranslator): ConsoleEntry[] {
  return firestoreResultLines(progress, t);
}

/** The roles the read-only hint names. */

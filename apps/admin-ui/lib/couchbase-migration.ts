/**
 * The Couchbase source on the migration screen (Couchbase Server 7.0 or newer, and Capella): the connection form
 * (held in memory only, never stored), the request bodies built from it, the `user@host:port/bucket` text the console
 * may show (never the password), and the console lines for the validation, the plan and the report. Like the other
 * document sources it has a proposal step: the collections and their mapping are approved before Start.
 *
 * The connection string carries hosts only (a couchbases:// string has no password in it); the user name and the
 * password are their own fields.
 */
import type { ConsoleEntry } from './migration-console';
import type { CouchbaseConnectionInput, CouchbaseImportRequest, CouchbaseValidateResult, ImportProgressData, MigrationProposal } from './types';
import { firestoreResultLines, formatBytes, notMigratedLines, type ProposalSummary } from './firestore-migration';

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
export function couchbaseConnectionProblem(form: CouchbaseForm): string {
  if (new TextEncoder().encode(form.caCertificate).length > MAX_COUCHBASE_CA_BYTES) return 'The CA certificate is larger than 16 KB.';
  if (form.mode === 'string') {
    const raw = form.connectionString.trim();
    if (!raw) return 'Enter the connection string.';
    if (raw.length > MAX_COUCHBASE_CONNECTION_STRING) return 'The connection string is longer than 2048 characters.';
    if (/^couchbase:\/\//i.test(raw)) return 'Use couchbases:// (the TLS form of the connection string).';
    if (!/^couchbases:\/\//i.test(raw)) return 'The connection string must start with couchbases://.';
    if (raw.includes('@')) return 'Put the user name and password in their own fields, not in the connection string.';
    if (!hostsOf(raw)) return 'The connection string has no host.';
  } else {
    if (!form.host.trim()) return 'Enter the cluster host.';
    if (parseCouchbasePort(form.port) == null) return 'The port must be a number from 1 to 65535.';
  }
  // No bucket: the test lists the buckets on the cluster to pick one.
  if (form.bucket.trim() && !BUCKET_RE.test(form.bucket.trim())) return 'A bucket name has only letters, digits, ".", "_", "-" and "%".';
  if (!form.username.trim()) return 'Enter the user name.';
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

const n = (v: number) => v.toLocaleString('en-US');

/** Console lines for a tested connection. */
export function couchbaseValidationLines(result: CouchbaseValidateResult): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    { level: 'success', text: `Connected to ${result.user}@${result.host}/${result.bucket}: ${result.version}` },
    result.tls.verified
      ? { level: 'info', text: 'The connection is encrypted and the cluster certificate was verified' }
      : { level: 'warn', text: 'The connection is encrypted, but the cluster certificate was not verified (trusted by your choice)' },
  ];
  const docs = result.estimatedDocuments != null ? `, about ${n(result.estimatedDocuments)} documents` : '';
  const size = result.sizeBytes != null ? `; about ${formatBytes(result.sizeBytes)}` : '';
  out.push({ level: 'info', text: `${n(result.collectionCount)} readable collection${result.collectionCount === 1 ? '' : 's'}${docs}${size}` });
  if (result.tooLarge && result.sizeBytes != null && result.maxSourceBytes != null) {
    out.push({
      level: 'warn',
      text: `The bucket holds about ${formatBytes(result.sizeBytes)}, above the limit of ${formatBytes(result.maxSourceBytes)}. Pick fewer collections: Start checks the picked ones against the limit.`,
    });
  }
  if (result.writeWarning) out.push({ level: 'warn', text: result.writeWarning });
  for (const w of result.warnings) out.push({ level: 'warn', text: w });
  out.push(...notMigratedLines(result.proposal.notMigrated));
  out.push({ level: 'info', text: 'Review the proposal in the Target pane and approve it to enable Start.' });
  return out;
}

/** The plan written when a Couchbase run starts. */
export function couchbasePlanLines(opts: {
  display: string;
  version?: string;
  targetName: string;
  proposal: MigrationProposal;
  summary: ProposalSummary;
  trusted: boolean;
}): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    { level: 'step', text: 'Plan' },
    { level: 'info', text: `Source: ${opts.version || 'Couchbase Server'}${opts.display ? ` at ${opts.display}` : ''} (read only)` },
    { level: 'info', text: `Target: new project "${opts.targetName}" with document collections` },
  ];
  const docs = opts.summary.documents != null ? `, about ${n(opts.summary.documents)} documents` : '';
  out.push({ level: 'info', text: `Collections: ${opts.summary.collections} selected${docs}` });
  for (const u of opts.proposal.units.filter((x) => !x.skip).slice(0, 30)) {
    out.push({ level: 'info', text: `${u.source} → ${u.target}` });
  }
  out.push({ level: 'info', text: 'Each document keeps its key as _id. Realtime is switched on for every migrated collection.' });
  if (opts.trusted) out.push({ level: 'warn', text: 'The cluster certificate is not verified for this connection.' });
  out.push({ level: 'warn', text: 'Couchbase users, roles and indexes are not migrated: add access policies and indexes to the new collections.' });
  return out;
}

/** The report of a Couchbase run as console lines (the document-source report). */
export function couchbaseResultLines(progress: ImportProgressData): ConsoleEntry[] {
  return firestoreResultLines(progress);
}

/** The roles the read-only hint names. */
export const COUCHBASE_READ_ONLY_ROLES = 'Data Reader (data_reader) and Query Select (query_select) on the bucket';

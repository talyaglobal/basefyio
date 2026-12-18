/**
 * The Firestore source on the migration screen: the key file read in the browser (held in memory only, never
 * stored), the collection list as rows for the table picker, the approved proposal sent at Start, and the
 * console lines for the plan and the report.
 */
import type { ConsoleEntry } from './migration-console';
import type {
  FirestoreCollectionInfo,
  ImportProgressData,
  MigrationProposal,
  NotMigratedEntry,
  SourceTableInfo,
} from './types';
import { tableKey } from './migration-tables';

/** Largest key file the browser reads (a real one is about 2.3 KB; the server takes up to 16 KB). */
export const MAX_KEY_FILE_BYTES = 16 * 1024;

export interface KeyFileSummary {
  projectId: string;
  clientEmail: string;
  /** For the console redactor only; never shown, never stored. */
  privateKey: string;
}

/**
 * What the screen shows about an uploaded key file, or the reason it is not one. The server parses the file again
 * and ignores everything but these three fields; nothing here is trusted.
 */
export function readKeyFile(text: string): { ok: true; key: KeyFileSummary } | { ok: false; error: string } {
  const notKey = 'This is not a service account key file. Choose the JSON key of a Google service account.';
  if (new TextEncoder().encode(text).length > MAX_KEY_FILE_BYTES) return { ok: false, error: notKey };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: notKey };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: notKey };
  const o = raw as Record<string, unknown>;
  if (o.type !== undefined && o.type !== 'service_account') return { ok: false, error: notKey };
  const projectId = typeof o.project_id === 'string' ? o.project_id : '';
  const clientEmail = typeof o.client_email === 'string' ? o.client_email : '';
  const privateKey = typeof o.private_key === 'string' ? o.private_key : '';
  if (!projectId || !clientEmail || !/PRIVATE KEY-----/.test(privateKey)) return { ok: false, error: notKey };
  return { ok: true, key: { projectId, clientEmail, privateKey } };
}

/** Everything the console must never print for this key: the whole file and the key itself. */
export function keyFileSecrets(text: string, key: KeyFileSummary | null): string[] {
  const out = [text];
  if (key) {
    out.push(key.privateKey, key.privateKey.replace(/\n/g, '\\n'));
    // The PEM body lines on their own, in case a message quotes one.
    for (const line of key.privateKey.split(/\\n|\n/)) if (line.length >= 32 && !line.startsWith('-----')) out.push(line);
  }
  return out.filter((s) => s.length >= 4);
}

/**
 * Collections as picker rows: grouped by their root collection ("users" holds "users" and "users/{}/posts"), with
 * the document count where Firestore gave one.
 */
export function collectionsAsTables(collections: readonly FirestoreCollectionInfo[]): SourceTableInfo[] {
  return collections.map((c) => ({
    schema: c.unit.split('/')[0],
    name: c.unit,
    rows: c.estimatedRows,
    indexes: null,
    primaryKey: null,
    uniques: null,
    references: [],
  }));
}

/** The picker key of a unit (the same `schema.name` the table picker uses). */
export function unitKey(unit: string): string {
  return tableKey({ schema: unit.split('/')[0], name: unit });
}

/** The proposal as approved: every unit the user unticked carries `skip: true`. */
export function approvedProposal(proposal: MigrationProposal, selected: ReadonlySet<string>): MigrationProposal {
  return {
    ...proposal,
    units: proposal.units.map((u) => ({ ...u, skip: !selected.has(unitKey(u.source)) })),
  };
}

export interface ProposalSummary {
  collections: number;
  documents: number | null;
  bytes: number | null;
  seconds: number | null;
}

/** Totals of the selected units (documents and bytes only when every selected one was counted). */
export function summarizeProposal(
  proposal: MigrationProposal,
  collections: readonly FirestoreCollectionInfo[],
  selected: ReadonlySet<string>,
): ProposalSummary {
  const picked = collections.filter((c) => selected.has(unitKey(c.unit)));
  const all = <K extends 'estimatedRows' | 'estimatedBytes'>(k: K) =>
    picked.every((c) => c[k] != null) ? picked.reduce((n, c) => n + (c[k] ?? 0), 0) : null;
  const documents = all('estimatedRows');
  const share = proposal.estimate.rows && documents != null ? documents / proposal.estimate.rows : null;
  return {
    collections: picked.length,
    documents,
    bytes: all('estimatedBytes'),
    seconds: proposal.estimate.seconds != null && share != null ? Math.max(1, Math.ceil(proposal.estimate.seconds * share)) : null,
  };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1)} h`;
}

const n = (v: number) => v.toLocaleString('en-US');

/** Console lines for a validated Firestore source. */
export function firestoreValidationLines(collections: readonly FirestoreCollectionInfo[], projectId: string): ConsoleEntry[] {
  const subs = collections.filter((c) => c.kind === 'subcollection').length;
  return [
    {
      level: 'success',
      text: `Connected to Firestore (project ${projectId}): ${collections.length - subs} collection${collections.length - subs === 1 ? '' : 's'}${subs ? ` and ${subs} subcollection${subs === 1 ? '' : 's'}` : ''} found`,
    },
    { level: 'info', text: 'Review the proposal in the Target pane and approve it to enable Start.' },
  ];
}

/** The plan written when a Firestore run starts. */
export function firestorePlanLines(opts: {
  projectId: string;
  targetName: string;
  proposal: MigrationProposal;
  summary: ProposalSummary;
}): ConsoleEntry[] {
  const out: ConsoleEntry[] = [
    { level: 'step', text: 'Plan' },
    { level: 'info', text: `Source: Firestore, project ${opts.projectId} (read only)` },
    { level: 'info', text: `Target: new project "${opts.targetName}" with document collections` },
  ];
  const docs = opts.summary.documents != null ? `, about ${n(opts.summary.documents)} documents` : '';
  out.push({ level: 'info', text: `Collections: ${opts.summary.collections} selected${docs}` });
  for (const u of opts.proposal.units.filter((x) => !x.skip).slice(0, 30)) {
    out.push({ level: 'info', text: `${u.source} → ${u.target}` });
  }
  out.push({ level: 'info', text: 'Realtime is switched on for every migrated collection.' });
  out.push({ level: 'warn', text: 'Firestore security rules are not migrated: add access policies to the new collections.' });
  return out;
}

/** How many documents, fields or collections did not come across (security rules are never read, so not counted). */
export function dataNotMigrated(entries: readonly NotMigratedEntry[] | undefined): number {
  return (entries ?? []).filter((e) => e.kind !== 'security rules').reduce((n, e) => n + e.count, 0);
}

/** "Not migrated" as console lines. */
export function notMigratedLines(entries: readonly NotMigratedEntry[] | undefined): ConsoleEntry[] {
  if (!entries?.length) return [];
  const out: ConsoleEntry[] = [{ level: 'step', text: 'Not migrated' }];
  for (const e of entries) {
    const where = e.name ? `${e.name}: ` : '';
    const ids = e.ids?.length ? ` (${e.ids.slice(0, 5).join(', ')}${e.ids.length > 5 || e.count > e.ids.length ? ', …' : ''})` : '';
    // A count of 0 means "not known" (subcollections under documents that were not sampled).
    out.push({ level: 'warn', text: `${where}${e.kind}${e.count > 0 ? `, ${n(e.count)}` : ''}: ${e.reason}${ids}` });
  }
  return out;
}

/** The report of a Firestore run as console lines: collections, reconciliation, what did not come across. */
export function firestoreResultLines(progress: ImportProgressData): ConsoleEntry[] {
  const out: ConsoleEntry[] = [];
  if (progress.tables?.length) {
    out.push({ level: 'step', text: `Collections (${progress.tables.length})` });
    for (const t of progress.tables) {
      const parts = [`source ${t.sourceRows == null ? 'unknown' : n(t.sourceRows)}`, `copied ${n(t.importedRows)}`];
      if (t.destinationRows != null) parts.push(`here ${n(t.destinationRows)}`);
      const text = `${t.table}: ${parts.join(' · ')}${t.note ? ` (${t.note})` : ''}`;
      out.push({ level: t.rowCountMismatch || t.note ? 'warn' : 'info', text });
    }
  }
  for (const name of progress.database.failedTables) out.push({ level: 'error', text: `Collection ${name} was not written` });
  out.push(...notMigratedLines(progress.notMigrated));
  for (const w of progress.warnings) out.push({ level: 'warn', text: w });
  const summary = `${n(progress.database.tables)} collections, ${n(progress.database.rows)} documents`;
  const issues = progress.warnings.length + progress.database.failedTables.length;
  out.push(
    issues > 0
      ? { level: 'warn', text: `Migration finished with ${issues} issue${issues === 1 ? '' : 's'}: ${summary}` }
      : { level: 'success', text: `Migration finished: ${summary}` },
  );
  return out;
}

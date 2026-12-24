/**
 * The Firestore source on the migration screen: the key file read in the browser (held in memory only, never
 * stored), the collection list as rows for the table picker, the approved proposal sent at Start, and the
 * console lines for the plan and the report.
 */
import { formatNumber, uiLocale } from '@/lib/format';
import type { Translator } from '@/lib/i18n/translator';
import type { ConsoleEntry, ConsoleTranslator } from './migration-console';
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
 * What the screen shows about an uploaded key file, or that it is not one (the screen says so). The server parses the file again
 * and ignores everything but these three fields; nothing here is trusted.
 */
export function readKeyFile(text: string): { ok: true; key: KeyFileSummary } | { ok: false } {
  if (new TextEncoder().encode(text).length > MAX_KEY_FILE_BYTES) return { ok: false };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
  const o = raw as Record<string, unknown>;
  if (o.type !== undefined && o.type !== 'service_account') return { ok: false };
  const projectId = typeof o.project_id === 'string' ? o.project_id : '';
  const clientEmail = typeof o.client_email === 'string' ? o.client_email : '';
  const privateKey = typeof o.private_key === 'string' ? o.private_key : '';
  if (!projectId || !clientEmail || !/PRIVATE KEY-----/.test(privateKey)) return { ok: false };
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

/** A number with a fixed count of decimals in the interface's language, never grouped. */
function fixed(value: number, digits: number): string {
  return value.toLocaleString(uiLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false });
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${fixed(n / 1024, 1)} KB`;
  if (n < 1024 ** 3) return `${fixed(n / 1024 / 1024, 1)} MB`;
  return `${fixed(n / 1024 ** 3, 2)} GB`;
}

export function formatDuration(seconds: number, t: Translator<'migration'>): string {
  if (seconds < 60) return t('duration.seconds', { count: seconds });
  if (seconds < 3600) return t('duration.minutes', { count: Math.round(seconds / 60) });
  return t('duration.hours', { hours: fixed(seconds / 3600, 1) });
}

/** Console lines for a validated Firestore source. */
export function firestoreValidationLines(
  collections: readonly FirestoreCollectionInfo[],
  projectId: string,
  t: ConsoleTranslator,
): ConsoleEntry[] {
  const subcollections = collections.filter((c) => c.kind === 'subcollection').length;
  const found = { project: projectId, collections: collections.length - subcollections };
  return [
    {
      level: 'success',
      text: subcollections ? t('connected.firestoreNested', { ...found, subcollections }) : t('connected.firestore', found),
    },
    { level: 'info', text: t('reviewProposal') },
  ];
}

/** The part of a document-source plan every product shares: the target, how much was picked, and the first units. */
export function documentPlanLines(
  opts: { targetName: string; proposal: MigrationProposal; summary: ProposalSummary },
  t: ConsoleTranslator,
): ConsoleEntry[] {
  const { collections: count, documents } = opts.summary;
  const out: ConsoleEntry[] = [
    { level: 'info', text: t('plan.targetDocuments', { name: opts.targetName }) },
    {
      level: 'info',
      text: documents != null ? t('plan.documentCollectionsCounted', { count, documents }) : t('plan.documentCollections', { count }),
    },
  ];
  for (const u of opts.proposal.units.filter((x) => !x.skip).slice(0, 30)) {
    out.push({ level: 'info', text: `${u.source} → ${u.target}` });
  }
  return out;
}

/** The plan written when a Firestore run starts. */
export function firestorePlanLines(
  opts: {
    projectId: string;
    targetName: string;
    proposal: MigrationProposal;
    summary: ProposalSummary;
  },
  t: ConsoleTranslator,
): ConsoleEntry[] {
  return [
    { level: 'step', text: t('plan.title') },
    { level: 'info', text: t('plan.sourceFirestore', { project: opts.projectId }) },
    ...documentPlanLines(opts, t),
    { level: 'info', text: t('plan.realtime') },
    { level: 'warn', text: t('plan.firestoreRules') },
  ];
}

/** How many documents, fields or collections did not come across (security rules are never read, so not counted). */
export function dataNotMigrated(entries: readonly NotMigratedEntry[] | undefined): number {
  return (entries ?? []).filter((e) => e.kind !== 'security rules').reduce((n, e) => n + e.count, 0);
}

/** "Not migrated" as console lines. Kind, reason and names are the server's. */
export function notMigratedLines(entries: readonly NotMigratedEntry[] | undefined, t: ConsoleTranslator): ConsoleEntry[] {
  if (!entries?.length) return [];
  const out: ConsoleEntry[] = [{ level: 'step', text: t('report.notMigrated') }];
  for (const e of entries) {
    const where = e.name ? `${e.name}: ` : '';
    const ids = e.ids?.length ? ` (${e.ids.slice(0, 5).join(', ')}${e.ids.length > 5 || e.count > e.ids.length ? ', …' : ''})` : '';
    // A count of 0 means "not known" (subcollections under documents that were not sampled).
    out.push({ level: 'warn', text: `${where}${e.kind}${e.count > 0 ? `, ${formatNumber(e.count)}` : ''}: ${e.reason}${ids}` });
  }
  return out;
}

/** The report of a Firestore run as console lines: collections, reconciliation, what did not come across. */
export function firestoreResultLines(progress: ImportProgressData, t: ConsoleTranslator): ConsoleEntry[] {
  const out: ConsoleEntry[] = [];
  if (progress.tables?.length) {
    out.push({ level: 'step', text: t('report.collections', { count: progress.tables.length }) });
    for (const row of progress.tables) {
      const parts = [
        row.sourceRows == null ? t('report.sourceUnknown') : t('report.source', { count: row.sourceRows }),
        t('report.copied', { count: row.importedRows }),
      ];
      if (row.destinationRows != null) parts.push(t('report.here', { count: row.destinationRows }));
      const text = `${row.table}: ${parts.join(' · ')}${row.note ? ` (${row.note})` : ''}`;
      out.push({ level: row.rowCountMismatch || row.note ? 'warn' : 'info', text });
    }
  }
  for (const name of progress.database.failedTables) out.push({ level: 'error', text: t('report.collectionFailed', { name }) });
  out.push(...notMigratedLines(progress.notMigrated, t));
  for (const w of progress.warnings) out.push({ level: 'warn', text: w });
  const totals = { collections: progress.database.tables, documents: progress.database.rows };
  const issues = progress.warnings.length + progress.database.failedTables.length;
  out.push(
    issues > 0
      ? { level: 'warn', text: t('finished.documentsIssues', { ...totals, issues }) }
      : { level: 'success', text: t('finished.documents', totals) },
  );
  return out;
}

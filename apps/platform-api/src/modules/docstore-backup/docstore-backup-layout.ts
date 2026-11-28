/**
 * Object layout of the document-store backups, and which runs retention removes.
 *
 *   bf-platform-docstore-backups/
 *     <YYYY-MM-DD>T<HHMMSS>Z/
 *       <db>/<collection>.bson.gz            raw BSON documents, gzip (mongodump format)
 *       <db>/<collection>.metadata.json.gz   indexes and options, as mongodump writes them
 *       manifest.json                        written last; a run without it is incomplete
 */

export const DOCSTORE_BACKUP_BUCKET = 'bf-platform-docstore-backups';
export const MANIFEST_NAME = 'manifest.json';

/** Incomplete runs (no manifest) younger than this may still be in progress elsewhere. */
export const INCOMPLETE_RUN_GRACE_DAYS = 2;

const RUN_ID = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ManifestCollection {
  name: string;
  documents: number;
  /** Size of the compressed `.bson.gz` object. */
  bytes: number;
  /** sha256 (hex) of the compressed `.bson.gz` object. */
  sha256: string;
  key: string;
  metadataKey: string;
}

export interface DocstoreBackupManifest {
  format: 1;
  id: string;
  startedAt: string;
  finishedAt: string;
  mongoVersion: string;
  database: string;
  /** True when every collection was read at one cluster time (snapshot read concern). */
  consistent: boolean;
  atClusterTime?: { t: number; i: number };
  /** Why the run fell back to plain reads, when it did. */
  fallbackReason?: string;
  collections: ManifestCollection[];
}

export function runIdFor(date: Date): string {
  const iso = date.toISOString(); // 2026-11-28T02:30:00.123Z
  return `${iso.slice(0, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
}

export function runIdTime(id: string): number | null {
  const m = RUN_ID.exec(id);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return Number.isFinite(t) ? t : null;
}

/** mongodump's escaping of a collection name in a file name (`%` and `/`). */
export function escapeCollectionName(name: string): string {
  return name.replace(/%/g, '%25').replace(/\//g, '%2F');
}

/** The Data Engine's own rule for turning the container into a MongoDB database name. */
export function docstoreDatabaseName(container: string): string {
  return (container || 'basefyio').replace(/[/\\. "$*<>:|?]/g, '_').slice(0, 63);
}

export function collectionKeys(runId: string, database: string, collection: string) {
  const base = `${runId}/${database}/${escapeCollectionName(collection)}`;
  return { key: `${base}.bson.gz`, metadataKey: `${base}.metadata.json.gz` };
}

export const manifestKey = (runId: string) => `${runId}/${MANIFEST_NAME}`;

export interface RunSummary {
  id: string;
  time: number;
  complete: boolean;
}

/** Group object names into runs; names outside the run layout are ignored (never touched). */
export function summariseRuns(objectNames: string[]): RunSummary[] {
  const runs = new Map<string, RunSummary>();
  for (const name of objectNames) {
    const slash = name.indexOf('/');
    if (slash <= 0) continue;
    const id = name.slice(0, slash);
    const time = runIdTime(id);
    if (time === null) continue;
    const run = runs.get(id) ?? { id, time, complete: false };
    if (name === manifestKey(id)) run.complete = true;
    runs.set(id, run);
  }
  return [...runs.values()].sort((a, b) => b.time - a.time);
}

/**
 * Runs to remove: complete runs older than the retention, except the newest
 * complete run whatever its age; incomplete runs older than the grace period.
 * `keep` (the run that just finished) is never selected.
 */
export function selectRunsToDelete(
  runs: RunSummary[],
  now: number,
  retentionDays: number,
  keep?: string,
): string[] {
  const days = Math.max(1, Math.floor(retentionDays));
  const newestComplete = runs.filter((r) => r.complete).sort((a, b) => b.time - a.time)[0];
  const out: string[] = [];
  for (const run of runs) {
    if (run.id === keep || run.id === newestComplete?.id) continue;
    const age = now - run.time;
    if (run.complete ? age > days * DAY_MS : age > INCOMPLETE_RUN_GRACE_DAYS * DAY_MS) out.push(run.id);
  }
  return out;
}

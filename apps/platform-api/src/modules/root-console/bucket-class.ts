import { PLATFORM_BUCKETS } from '../storage/bucket-names';
import { DEFAULT_PITR_ARCHIVE_BUCKET } from '../projects/pitr-cluster/pitr-cluster.config';

/**
 * What a physical bucket is, for the console's storage and disk views. One classifier, so the
 * Overview, the Storage page and the Disk panel never disagree about the same bucket.
 *
 *  - `backups`         our own backups and WAL archive (never reclaimable by hand)
 *  - `platform`        other platform-owned buckets (exports, imports, feedback, marketing)
 *  - `project`         buckets of a project that still exists (ACTIVE, PAUSED, DEACTIVATED, ...):
 *                      a deactivated project is only switched off and can be reactivated, so its
 *                      files are live data
 *  - `deleted_project` buckets of a DELETED project: the only owned bucket that can be reclaimed
 *  - `orphan`          not a platform bucket and no project row claims it
 */
export type BucketClass = 'project' | 'deleted_project' | 'backups' | 'platform' | 'orphan';

/** Platform buckets that hold backups, plus the PITR archive bucket (`basefyio-pg-backups`). */
const BACKUP_BUCKETS: ReadonlySet<string> = new Set([
  'bf-platform-pitr',
  'bf-platform-auto-backups',
  'bf-platform-docstore-backups',
  DEFAULT_PITR_ARCHIVE_BUCKET,
]);

/** Platform-owned buckets carry a `-platform-` infix under either naming generation. */
const PLATFORM_BUCKET_RE = /^(bf|kb)-platform-/;

function backupBuckets(env: NodeJS.ProcessEnv): ReadonlySet<string> {
  const configured = (env.PITR_ARCHIVE_BUCKET || '').trim();
  return configured && !BACKUP_BUCKETS.has(configured) ? new Set([...BACKUP_BUCKETS, configured]) : BACKUP_BUCKETS;
}

export function classifyStorageBucket(
  bucket: string,
  projectStatus: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): BucketClass {
  if (backupBuckets(env).has(bucket)) return 'backups';
  if (PLATFORM_BUCKETS.includes(bucket) || PLATFORM_BUCKET_RE.test(bucket)) return 'platform';
  if (!projectStatus) return 'orphan';
  return projectStatus === 'DELETED' ? 'deleted_project' : 'project';
}

/** Classes whose bytes can plausibly be reclaimed: deleted projects and buckets nobody owns. */
export const RECLAIMABLE_CLASSES: readonly BucketClass[] = ['deleted_project', 'orphan'];

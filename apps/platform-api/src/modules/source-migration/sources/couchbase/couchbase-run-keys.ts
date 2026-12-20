/**
 * Redis keys of a Couchbase migration, shared by the service that starts and runs it and by the import service that
 * cancels and recovers jobs on the shared queue. No imports of either side, so both can load it. The team lock is
 * the one common to every source (job/team-lock.ts) and the cancel flag the shared one of the import queue
 * (job/cancel-flags.ts); only the job name and the TTLs are Couchbase's own.
 */
export { ADD_DISTINCT_TARGET, EXTEND_IF_OWNER, RELEASE_IF_OWNER, REPLACE_IF_EQUAL, type RedisLike } from '../postgres/postgres-run-keys';

/** Job name on the shared import queue. */
export const COUCHBASE_JOB_NAME = 'couchbase-import';

/** Longer than the 8 h job ceiling, so a live job never loses its lock. */
export const COUCHBASE_TEAM_LOCK_TTL_S = 9 * 60 * 60;
/** While a start request is still creating the project. */
export const COUCHBASE_TEAM_LOCK_SETUP_TTL_S = 15 * 60;

/** Whether a queued job never started (BullMQ sets processedOn when a worker takes it). */
export function couchbaseJobNeverRan(job: { processedOn?: number | null } | null | undefined): boolean {
  return !job?.processedOn;
}

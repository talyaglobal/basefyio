/**
 * Redis keys of a MongoDB migration, shared by the service that starts and runs it and by the import service that
 * cancels and recovers jobs on the shared queue. No imports of either side, so both can load it. The lock scripts
 * are those of the other optional sources (same semantics: SET NX, owner token, `<token>:<jobId>`).
 *
 * The team lock below is the per-source lock as the PostgreSQL source has it (postgres-run-keys.ts). When the
 * locks become one for all sources, `mongodbTeamLockKey` and `releaseMongoTeamLock` are the two names to point
 * at the common helper.
 */
export { EXTEND_IF_OWNER, RELEASE_IF_OWNER, REPLACE_IF_EQUAL, type RedisLike } from '../firestore/firestore-run-keys';
export { ADD_DISTINCT_TARGET } from '../postgres/postgres-run-keys';
import { RELEASE_IF_OWNER, type RedisLike } from '../firestore/firestore-run-keys';

/** Job name on the shared import queue. */
export const MONGODB_JOB_NAME = 'mongodb-import';

/** Longer than the 8 h job ceiling, so a live job never loses its lock. */
export const MONGODB_TEAM_LOCK_TTL_S = 9 * 60 * 60;
/** While a start request is still creating the project. */
export const MONGODB_TEAM_LOCK_SETUP_TTL_S = 15 * 60;
export const MONGODB_CANCEL_TTL_S = 60 * 60;

export function mongodbTeamLockKey(teamId: string): string {
  return `lock:mongodb-migration:team:${teamId}`;
}

export function mongodbCancelKey(jobId: string): string {
  return `mongodb-migration:cancel:${jobId}`;
}

/** Whether a queued job never started (BullMQ sets processedOn when a worker takes it). */
export function mongodbJobNeverRan(job: { processedOn?: number | null } | null | undefined): boolean {
  return !job?.processedOn;
}

/** Best effort: the TTL frees the lock anyway. */
export async function releaseMongoTeamLock(client: RedisLike | undefined, teamId: string | undefined, token: string | undefined): Promise<void> {
  if (!client || !teamId || !token) return;
  try {
    await client.eval(RELEASE_IF_OWNER, 1, mongodbTeamLockKey(teamId), token);
  } catch {
    /* the TTL is the backstop */
  }
}

/**
 * Redis keys of a PocketBase migration, shared by the service that starts and runs it and by the import service that
 * cancels and recovers jobs on the shared queue. No imports of either side, so both can load it. The team lock is
 * the one common to every source (job/team-lock.ts) and the cancel flag the shared one of the import queue
 * (job/cancel-flags.ts); only the job name and the TTLs are PocketBase's own.
 */
import { releasePostgresTeamLock, type RedisLike } from '../postgres/postgres-run-keys';
import { migrationTeamLockKey } from '../../job/team-lock';

/** Job name on the shared import queue. */
export const POCKETBASE_JOB_NAME = 'pocketbase-import';

/** Longer than the 8 h job ceiling, so a live job never loses its lock. */
export const POCKETBASE_TEAM_LOCK_TTL_S = 9 * 60 * 60;
/** While a start request is still creating the project. */
export const POCKETBASE_TEAM_LOCK_SETUP_TTL_S = 15 * 60;

export function pocketbaseTeamLockKey(teamId: string): string {
  return migrationTeamLockKey(teamId);
}

/** Whether a queued job never started (BullMQ sets processedOn when a worker takes it). */
export function pocketbaseJobNeverRan(job: { processedOn?: number | null } | null | undefined): boolean {
  return !job?.processedOn;
}

/** Best effort: the TTL frees the lock anyway (the team lock is one key for every source). */
export function releasePocketbaseTeamLock(client: RedisLike | undefined, teamId: string | undefined, token: string | undefined): Promise<void> {
  return releasePostgresTeamLock(client, teamId, token);
}

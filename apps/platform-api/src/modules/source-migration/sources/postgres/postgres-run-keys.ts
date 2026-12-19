/**
 * Redis keys and limits of a PostgreSQL migration, shared by the service that starts and runs it and by the import
 * service that cancels and recovers jobs on the shared queue. No imports of either side, so both can load it. The
 * lock scripts are those of the other optional source (same semantics: SET NX, owner token, `<token>:<jobId>`).
 */
export { EXTEND_IF_OWNER, RELEASE_IF_OWNER, REPLACE_IF_EQUAL, type RedisLike } from '../firestore/firestore-run-keys';
import { RELEASE_IF_OWNER, type RedisLike } from '../firestore/firestore-run-keys';
import { migrationTeamLockKey } from '../../job/team-lock';

/** Job name on the shared import queue. */
export const POSTGRES_JOB_NAME = 'postgres-import';

/** Longer than the 8 h job ceiling, so a live job never loses its lock. */
export const POSTGRES_TEAM_LOCK_TTL_S = 9 * 60 * 60;
/** While a start request is still creating the project. */
export const POSTGRES_TEAM_LOCK_SETUP_TTL_S = 15 * 60;
export const POSTGRES_CANCEL_TTL_S = 60 * 60;

/** The team lock common to every source (job/team-lock.ts). */
export function postgresTeamLockKey(teamId: string): string {
  return migrationTeamLockKey(teamId);
}

export function postgresCancelKey(jobId: string): string {
  return `postgres-migration:cancel:${jobId}`;
}

/** Whether a queued job never started (BullMQ sets processedOn when a worker takes it). */
export function postgresJobNeverRan(job: { processedOn?: number | null } | null | undefined): boolean {
  return !job?.processedOn;
}

/** Best effort: the TTL frees the lock anyway. */
export async function releasePostgresTeamLock(client: RedisLike | undefined, teamId: string | undefined, token: string | undefined): Promise<void> {
  if (!client || !teamId || !token) return;
  try {
    await client.eval(RELEASE_IF_OWNER, 1, postgresTeamLockKey(teamId), token);
  } catch {
    /* the TTL is the backstop */
  }
}

/**
 * Adds a source address to the team's set of the day and refuses (returns 0) when it is new and the set is full:
 * at most ARGV[3] distinct sources per team per window (plan, section 3: 20 distinct targets per team per day).
 */
export const ADD_DISTINCT_TARGET = `
local added = redis.call('SADD', KEYS[1], ARGV[1])
if redis.call('TTL', KEYS[1]) < 0 then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2])) end
if added == 1 and redis.call('SCARD', KEYS[1]) > tonumber(ARGV[3]) then
  redis.call('SREM', KEYS[1], ARGV[1])
  return 0
end
return 1
`;

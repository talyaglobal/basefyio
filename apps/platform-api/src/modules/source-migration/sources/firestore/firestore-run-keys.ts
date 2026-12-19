/**
 * Redis keys of a Firestore migration, shared by the service that starts and runs it and by the import service
 * that cancels and recovers jobs on the shared queue. It imports only job/team-lock, so both sides load it without
 * pulling in the other.
 *
 *  - The team lock: one migration per team at a time, of any source (job/team-lock.ts). Taken with SET NX before anything is created,
 *    released by the job when it ends (or by cancel / the stale sweep); the TTL is the backstop for a worker
 *    that died. Value `<token>` while the start request runs, `<token>:<jobId>` once the job is queued.
 *  - The cancel flag: set by the cancel route, read by the worker running the job on any replica.
 */

import { migrationTeamLockKey } from '../../job/team-lock';

/** Job name on the shared import queue. */
export const FIRESTORE_JOB_NAME = 'firestore-import';

/** Longer than the 8 h job ceiling, so a live job never loses its lock. Set when the job is named and again
 * when the worker starts it, so a job that waited in the queue cannot outlive its lock. */
export const FIRESTORE_TEAM_LOCK_TTL_S = 9 * 60 * 60;
/** While a start request is still creating the project (bare token): a pod that dies here blocks the team only
 * this long. */
export const FIRESTORE_TEAM_LOCK_SETUP_TTL_S = 15 * 60;
export const FIRESTORE_CANCEL_TTL_S = 60 * 60;

/** The team lock common to every source (job/team-lock.ts): a Firestore and a PostgreSQL migration never run at once. */
export function firestoreTeamLockKey(teamId: string): string {
  return migrationTeamLockKey(teamId);
}

export function firestoreCancelKey(jobId: string): string {
  return `firestore-migration:cancel:${jobId}`;
}

/** Deletes the lock only when the value still starts with the caller's token (never someone else's lock). */
export const RELEASE_IF_OWNER = `
local v = redis.call('GET', KEYS[1])
if v and string.sub(v, 1, string.len(ARGV[1])) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/** Replaces the lock only when it still holds the value the caller saw (a stale lock taken over). */
export const REPLACE_IF_EQUAL = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
  return 1
end
return 0
`;

/** Sets a new TTL only when the lock still starts with the caller's token. */
export const EXTEND_IF_OWNER = `
local v = redis.call('GET', KEYS[1])
if v and string.sub(v, 1, string.len(ARGV[1])) == ARGV[1] then
  return redis.call('EXPIRE', KEYS[1], tonumber(ARGV[2]))
end
return 0
`;

/**
 * Whether a queued job never started (BullMQ sets processedOn when a worker takes it). Only then may someone
 * other than the job release its team lock: a job that ran may still be winding down after it was failed.
 */
export function firestoreJobNeverRan(job: { processedOn?: number | null } | null | undefined): boolean {
  return !job?.processedOn;
}

export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(...args: any[]): Promise<unknown>;
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
}

/** Best effort: the TTL frees the lock anyway. */
export async function releaseFirestoreTeamLock(client: RedisLike | undefined, teamId: string | undefined, token: string | undefined): Promise<void> {
  if (!client || !teamId || !token) return;
  try {
    await client.eval(RELEASE_IF_OWNER, 1, firestoreTeamLockKey(teamId), token);
  } catch {
    /* the TTL is the backstop */
  }
}

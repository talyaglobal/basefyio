/**
 * One running migration per team, whatever its source: every source in source-migration takes this one key
 * (SET NX, value `<token>` while the start request runs, `<token>:<jobId>` once the job is queued) and releases
 * it only with its own token. No imports, so the run-key modules of each source and the import service can load it.
 *
 * The Supabase import keeps its own per-project rules and does not take this lock.
 */
export function migrationTeamLockKey(teamId: string): string {
  return `lock:source-migration:team:${teamId}`;
}

/** The answer to a start while another migration of the team, of any source, holds the lock. */
export const MIGRATION_TEAM_BUSY = 'A migration is already running for this team. Wait for it to finish, then start the next one.';

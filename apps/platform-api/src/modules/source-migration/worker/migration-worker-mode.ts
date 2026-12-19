/**
 * MIGRATION_WORKER: where imports from user-supplied hosts run (owner decision 2026-12-18: in their own
 * Deployment with its own egress policy, not in the internet-facing api pods).
 *
 *  - unset (`default`): today's behaviour. The api process consumes the import queue; nothing else changes.
 *  - `off`: this api process does not consume the import/migration queues. Enqueueing, status and cancel routes
 *    keep working; a separate worker runs the jobs.
 *  - `only`: this process is the migration worker. It boots `MigrationWorkerModule` (the import processor, what it
 *    needs, and `/api/health`) instead of the api, with no public routes, no other queue consumers and none of the
 *    api's boot sweeps and schedulers.
 *
 * No imports, so every module can read it without pulling anything in.
 */
export type MigrationWorkerMode = 'default' | 'off' | 'only';

type Env = Record<string, string | undefined>;

function raw(env: Env): string {
  return String(env.MIGRATION_WORKER ?? '').trim().toLowerCase();
}

/** The mode, or an error for a value that is none of the three (a typo must not boot the wrong process). */
export function parseMigrationWorkerMode(env: Env = process.env): MigrationWorkerMode {
  const v = raw(env);
  if (v === '') return 'default';
  if (v === 'off' || v === 'only') return v;
  throw new Error(`MIGRATION_WORKER must be unset, "off" or "only" (got "${String(env.MIGRATION_WORKER).slice(0, 20)}")`);
}

/** Lenient read for hooks and module lists: an invalid value reads as `default` (the boot refuses it first). */
export function migrationWorkerMode(env: Env = process.env): MigrationWorkerMode {
  try {
    return parseMigrationWorkerMode(env);
  } catch {
    return 'default';
  }
}

/** This process is the migration worker: api-only boot work and schedulers stay off. */
export function isMigrationWorkerProcess(env: Env = process.env): boolean {
  return migrationWorkerMode(env) === 'only';
}

/** This process consumes the import/migration queues (`default` and `only`, not `off`). */
export function consumesMigrationQueues(env: Env = process.env): boolean {
  return migrationWorkerMode(env) !== 'off';
}

/**
 * The switch is set on this process, so the queue may be consumed by another process (a worker, or api pods while
 * a worker runs). Cross-process cancel reads and the lock-aware stale sweep apply then; unset keeps today's paths.
 */
export function migrationWorkerSeparated(env: Env = process.env): boolean {
  return migrationWorkerMode(env) !== 'default';
}

/** Providers listed only where the migration queues are consumed: `[...]` in `default`/`only`, `[]` in `off`. */
export function migrationConsumers<T>(providers: T[], env: Env = process.env): T[] {
  return consumesMigrationQueues(env) ? providers : [];
}
